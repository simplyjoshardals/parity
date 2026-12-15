// Spike 3E (scenario 7): a multipart upload route with hard limits, tested with inject().
//
// Like the webhook plugin this is deliberately NOT wrapped in `fastify-plugin`: @fastify/multipart
// registers a `multipart/form-data` parser, and that parser must exist only for this route.
//
// The file is never held in memory or on disk here: it is read as a stream, counted and hashed.
// That is enough to prove the limits. The real import slice replaces the sink with a parser.
//
// The numbers below are RECOMMENDED DEFAULTS, not measured figures. BACKEND_CONTRACT names
// FILE_TOO_LARGE but gives no size. 25 MiB is a few hundred thousand rows of a provider settlement
// or bank statement export, which is far more than a merchant of this size produces in a month, and
// it costs no memory because the file is streamed. The import slice confirms it against real files.

import { createHash } from "node:crypto";
import multipart from "@fastify/multipart";
import { IdSchema, ProblemSchema, type FieldError } from "@parity/contracts";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { fieldErrorsFromIssues, SpikeProblemError } from "./problem-map.ts";

export type UploadLimits = {
  /** Largest file, in bytes. */
  readonly fileSizeBytes: number;
  /** Files per request. */
  readonly files: number;
  /** Text fields per request. */
  readonly fields: number;
  /** Largest text field value, in bytes. */
  readonly fieldSizeBytes: number;
};

export const DEFAULT_UPLOAD_LIMITS: UploadLimits = {
  fileSizeBytes: 25 * 1024 * 1024,
  files: 1,
  fields: 5,
  fieldSizeBytes: 1024,
};

export const UploadResultSchema = z.object({
  accountId: IdSchema,
  filename: z.string(),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

/** The text fields of the form. Strict, so a stray field is reported, not ignored. */
const UploadFieldsSchema = z.strictObject({ accountId: IdSchema });

const FILE_FIELD = "file";

export type UploadPluginOptions = { readonly limits?: UploadLimits };

/** BACKEND_CONTRACT section 3.x: an import is a CSV or a JSON file. Extension and MIME type must agree. */
const ALLOWED_FILES: readonly { readonly extension: string; readonly mimetype: string }[] = [
  { extension: ".csv", mimetype: "text/csv" },
  { extension: ".json", mimetype: "application/json" },
];

/**
 * The browser tells us the MIME type and the file name, so both are only claims. This stops a
 * wrong file before a single byte of it is read. The import slice still has to parse the content.
 */
function isAllowedFile(filename: string, mimetype: string): boolean {
  const name = filename.toLowerCase();
  const type = mimetype.toLowerCase();
  return ALLOWED_FILES.some((file) => name.endsWith(file.extension) && type === file.mimetype);
}

/**
 * Anything thrown while READING the form is the client's problem, not ours. Our own problems and
 * Fastify/multipart errors (they carry an `FST_` code) pass through unchanged. The parser itself
 * (@fastify/busboy) throws a plain Error for a body that ends early, which would otherwise be a 500.
 */
function asUploadProblem(
  error: unknown,
  log: { warn: (object: object, message: string) => void },
): unknown {
  if (error instanceof SpikeProblemError) return error;
  if (typeof error === "object" && error !== null && "code" in error) {
    const code: unknown = error.code;
    if (typeof code === "string" && code.startsWith("FST_")) return error;
  }
  log.warn({ err: error }, "the upload body could not be parsed");
  return new SpikeProblemError("VALIDATION_FAILED", undefined, "The upload could not be read.");
}

export const uploadPlugin: FastifyPluginAsyncZod<UploadPluginOptions> = async (app, options) => {
  const limits = options.limits ?? DEFAULT_UPLOAD_LIMITS;

  await app.register(multipart, {
    throwFileSizeLimit: true,
    limits: {
      fileSize: limits.fileSizeBytes,
      files: limits.files,
      fields: limits.fields,
      fieldSize: limits.fieldSizeBytes,
      // Every file and field is a part. This is the hard ceiling on how much form there is.
      parts: limits.files + limits.fields,
    },
  });

  app.post(
    "/api/v1/spike/uploads",
    {
      schema: {
        consumes: ["multipart/form-data"],
        response: {
          200: UploadResultSchema,
          413: ProblemSchema,
          415: ProblemSchema,
          422: ProblemSchema,
        },
      },
    },
    async (request) => {
      const fields: Record<string, string> = {};
      const problems: FieldError[] = [];
      let received: { filename: string; bytes: number; sha256: string } | undefined;

      try {
        for await (const part of request.parts()) {
          if (part.type === "file") {
            if (part.fieldname !== FILE_FIELD || received !== undefined) {
              // The limits plugin already refuses a second file; this guards a wrongly named one.
              part.file.resume();
              problems.push({
                path: part.fieldname,
                code: "UNKNOWN_PARAMETER",
                message: "This parameter is not accepted.",
              });
              continue;
            }
            // Decide on the claimed type BEFORE reading any of the bytes.
            if (!isAllowedFile(part.filename, part.mimetype)) {
              throw new SpikeProblemError(
                "UNSUPPORTED_FILE_TYPE",
                undefined,
                "Only .csv (text/csv) and .json (application/json) files are accepted.",
              );
            }
            const hash = createHash("sha256");
            let bytes = 0;
            // busboy cuts the stream at the limit but ends it only when the WHOLE part has arrived,
            // and may deliver no further chunk to look at `truncated` on. Its `limit` event fires
            // the moment the limit is crossed. Destroying the stream with the problem makes the
            // loop below throw at once; leaving the loop unpipes the parser, so the rest of the
            // request is not read (ADR 0016, 3E).
            part.file.once("limit", () => {
              part.file.destroy(new SpikeProblemError("FILE_TOO_LARGE"));
            });
            for await (const chunk of part.file) {
              bytes += chunk.length;
              hash.update(chunk);
            }
            if (part.file.truncated) throw new SpikeProblemError("FILE_TOO_LARGE");
            received = { filename: part.filename, bytes, sha256: hash.digest("hex") };
          } else {
            if (part.valueTruncated || part.fieldnameTruncated) {
              problems.push({
                path: part.fieldname,
                code: "FIELD_TOO_LONG",
                message: "This field is too long.",
              });
            } else if (Object.hasOwn(fields, part.fieldname)) {
              problems.push({
                path: part.fieldname,
                code: "DUPLICATE_FIELD",
                message: "This field was sent more than once.",
              });
            } else {
              fields[part.fieldname] = String(part.value);
            }
          }
        }
      } catch (error) {
        throw asUploadProblem(error, request.log);
      }

      const parsed = UploadFieldsSchema.safeParse(fields);
      if (!parsed.success) problems.push(...fieldErrorsFromIssues(parsed.error.issues, "body"));
      if (received === undefined) {
        problems.push({ path: FILE_FIELD, code: "REQUIRED", message: "Send the file." });
      }
      if (problems.length > 0 || !parsed.success || received === undefined) {
        throw new SpikeProblemError("VALIDATION_FAILED", problems);
      }
      return { accountId: parsed.data.accountId, ...received };
    },
  );
};
