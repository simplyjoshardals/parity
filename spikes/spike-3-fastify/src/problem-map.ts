// Spike 3E: turn every failure into one RFC 9457 problem (BACKEND_CONTRACT 1.1) the UI can branch on.
//
// Why this exists instead of reusing apps/api/src/plugins/errors.ts: spikes never import the app, and
// that plugin reads Ajv-shaped validation errors. fastify-type-provider-zod builds a different shape
// (`keyword` is the lowercase Zod issue code, unknown keys travel in `params.keys`, and the
// failing part is in `error.validationContext`). Copying the Ajv mapper would silently lose
// UNKNOWN_PARAMETER. ADR 0016 (3E) lists the exact change the production plugin needs.

import { ERROR_STATUS, type ErrorCode, type FieldError, type Problem } from "@parity/contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
} from "fastify-type-provider-zod";

export const PROBLEM_CONTENT_TYPE = "application/problem+json";

const SPEC = {
  VALIDATION_FAILED: { title: "Validation failed", detail: "The request did not pass validation." },
  FILE_TOO_LARGE: { title: "File too large", detail: "The file is larger than the allowed size." },
  UNSUPPORTED_FILE_TYPE: {
    title: "Unsupported file type",
    detail: "This kind of file, or this kind of request, is not accepted here.",
  },
  NOT_FOUND: { title: "Not found", detail: "There is nothing at this address." },
  INTERNAL_ERROR: {
    title: "Something went wrong",
    detail: "The server could not finish the request.",
  },
} as const satisfies Partial<Record<ErrorCode, { title: string; detail: string }>>;

export type SpikeProblemCode = keyof typeof SPEC;

/** Thrown by route code for a failure it has already classified. */
export class SpikeProblemError extends Error {
  readonly code: SpikeProblemCode;
  readonly errors: readonly FieldError[] | undefined;

  constructor(code: SpikeProblemCode, errors?: readonly FieldError[], detail?: string) {
    super(detail ?? SPEC[code].detail);
    this.name = "SpikeProblemError";
    this.code = code;
    this.errors = errors;
  }
}

/** The part of a Zod issue (or of the type provider's copy of it) that the field error needs. */
export type IssueLike = {
  readonly path: readonly PropertyKey[];
  readonly code: string;
  readonly message: string;
  /** Only on `unrecognized_keys`: the names that were not allowed. */
  readonly keys?: readonly string[];
};

const MAX_FIELD_ERRORS = 50;

/**
 * Zod has no "required" code: a missing value is `invalid_type` with the message "... received
 * undefined". BACKEND_CONTRACT 1.1 names `REQUIRED`, and the UI shows "Required" and "Invalid"
 * differently, so a missing value gets `REQUIRED`. This reads Zod's message, which is why Zod is
 * pinned exactly and `contract.inject.test.ts` fails if a new version words it differently.
 */
const MISSING_VALUE = /received undefined$/;

function codeOf(issue: IssueLike): string {
  return issue.code === "invalid_type" && MISSING_VALUE.test(issue.message)
    ? "REQUIRED"
    : issue.code.toUpperCase();
}

/** `["items", 1, "recordId"]` becomes `items[1].recordId`. Nothing left means the whole input. */
function formatPath(path: readonly PropertyKey[], fallback: string): string {
  let out = "";
  for (const segment of path) {
    if (typeof segment === "number") out += `[${segment}]`;
    else if (typeof segment === "string") out += out === "" ? segment : `.${segment}`;
  }
  return out === "" ? fallback : out;
}

/** One field error per problem. An unrecognised key is reported by its own name. */
export function fieldErrorsFromIssues(
  issues: readonly IssueLike[],
  where: string,
): readonly FieldError[] {
  const out: FieldError[] = [];
  for (const issue of issues) {
    if (issue.code === "unrecognized_keys" && issue.keys !== undefined) {
      for (const key of issue.keys) {
        out.push({
          path: formatPath([...issue.path, key], where),
          code: "UNKNOWN_PARAMETER",
          message: "This parameter is not accepted.",
        });
      }
    } else {
      out.push({
        path: formatPath(issue.path, where),
        code: codeOf(issue),
        message: issue.message,
      });
    }
  }
  return out.slice(0, MAX_FIELD_ERRORS);
}

type ProviderValidationItem = {
  readonly instancePath: string;
  readonly keyword: string;
  readonly message?: string | undefined;
  readonly params: Readonly<Record<string, unknown>>;
};

/** The provider writes `instancePath` as `/a/0/b`. Turn it back into path segments. */
function issuesFromProvider(items: readonly ProviderValidationItem[]): readonly IssueLike[] {
  return items.map((item) => {
    const path = item.instancePath
      .split("/")
      .slice(1)
      .filter((segment) => segment !== "")
      .map((segment) => (/^\d+$/.test(segment) ? Number(segment) : segment));
    const rawKeys = item.params["keys"];
    const keys =
      Array.isArray(rawKeys) && rawKeys.every((key): key is string => typeof key === "string")
        ? rawKeys
        : undefined;
    return {
      path,
      code: item.keyword,
      message: item.message ?? "Invalid value.",
      ...(keys === undefined ? {} : { keys }),
    };
  });
}

export type MappedProblem = {
  readonly code: ErrorCode;
  readonly detail: string;
  readonly errors?: readonly FieldError[];
  /** What the handler should log. Rejections are routine; the other two are bugs. */
  readonly log: "rejected" | "response_schema" | "internal";
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const validation = (detail: string, errors?: readonly FieldError[]): MappedProblem => ({
  code: "VALIDATION_FAILED",
  detail,
  ...(errors === undefined ? {} : { errors }),
  log: "rejected",
});

const tooMany = (path: string, code: string, message: string): MappedProblem =>
  validation("The upload has more parts than allowed.", [{ path, code, message }]);

/** Total: any thrown value, including a string or `undefined`, ends up as a problem. */
export function mapError(error: unknown): MappedProblem {
  if (error instanceof SpikeProblemError) {
    return {
      code: error.code,
      detail: error.message,
      ...(error.errors === undefined ? {} : { errors: error.errors }),
      log: "rejected",
    };
  }
  if (!isRecord(error))
    return { code: "INTERNAL_ERROR", detail: SPEC.INTERNAL_ERROR.detail, log: "internal" };

  if (hasZodFastifySchemaValidationErrors(error)) {
    const where =
      typeof error["validationContext"] === "string" ? error["validationContext"] : "body";
    return validation(
      SPEC.VALIDATION_FAILED.detail,
      fieldErrorsFromIssues(issuesFromProvider(error.validation), where),
    );
  }
  // `isResponseSerializationError` reads `'method' in value`, which throws on a primitive, so it
  // only ever sees an object here.
  if (isResponseSerializationError(error)) {
    return { code: "INTERNAL_ERROR", detail: SPEC.INTERNAL_ERROR.detail, log: "response_schema" };
  }

  switch (error["code"]) {
    case "FST_REQ_FILE_TOO_LARGE":
      return { code: "FILE_TOO_LARGE", detail: SPEC.FILE_TOO_LARGE.detail, log: "rejected" };
    case "FST_FILES_LIMIT":
      return tooMany("file", "TOO_MANY_FILES", "Send one file.");
    case "FST_FIELDS_LIMIT":
    case "FST_PARTS_LIMIT":
      return tooMany("body", "TOO_MANY_FIELDS", "Too many form fields.");
    case "FST_INVALID_MULTIPART_CONTENT_TYPE":
      return {
        code: "UNSUPPORTED_FILE_TYPE",
        detail: "Send the file as multipart/form-data.",
        log: "rejected",
      };
    case "FST_MP_PREMATURE_CLOSE":
    case "FST_PROTO_VIOLATION":
      return validation("The upload could not be read.");
    default:
      break;
  }

  const status = error["statusCode"];
  if (status === 413)
    return { code: "FILE_TOO_LARGE", detail: SPEC.FILE_TOO_LARGE.detail, log: "rejected" };
  if (status === 415) {
    return {
      code: "UNSUPPORTED_FILE_TYPE",
      detail: SPEC.UNSUPPORTED_FILE_TYPE.detail,
      log: "rejected",
    };
  }
  // Fastify's own 400s: invalid JSON, empty JSON body, malformed Content-Type.
  if (status === 400) return validation("The request body could not be read.");
  return { code: "INTERNAL_ERROR", detail: SPEC.INTERNAL_ERROR.detail, log: "internal" };
}

const problemType = (code: ErrorCode): string =>
  `https://parity.example/problems/${code.toLowerCase().replaceAll("_", "-")}`;

const titleOf = (code: ErrorCode): string =>
  code in SPEC ? SPEC[code as SpikeProblemCode].title : code;

export function buildProblem(mapped: MappedProblem, correlationId: string): Problem {
  return {
    type: problemType(mapped.code),
    title: titleOf(mapped.code),
    status: ERROR_STATUS[mapped.code],
    code: mapped.code,
    detail: mapped.detail,
    correlationId,
    ...(mapped.errors === undefined ? {} : { errors: [...mapped.errors] }),
  };
}

function sendProblem(
  request: FastifyRequest,
  reply: FastifyReply,
  mapped: MappedProblem,
): FastifyReply {
  const problem = buildProblem(mapped, request.id);
  // A 413 is sent while the client may still be uploading. Closing the connection after the
  // response is what makes it stop. Node already adds this itself today when it has not read the
  // whole body; saying it here means the behaviour does not depend on that internal detail.
  if (problem.status === 413) reply.header("connection", "close");
  return reply.code(problem.status).type(PROBLEM_CONTENT_TYPE).send(problem);
}

/** Call on the root instance before any route is registered, so every context inherits it. */
export function installProblemHandlers(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) =>
    sendProblem(request, reply, {
      code: "NOT_FOUND",
      detail: SPEC.NOT_FOUND.detail,
      log: "rejected",
    }),
  );
  app.setErrorHandler((error: unknown, request, reply) => {
    const mapped = mapError(error);
    if (mapped.log === "internal") request.log.error({ err: error }, "unhandled error");
    else if (mapped.log === "response_schema") {
      request.log.error({ err: error }, "the response did not match its schema");
    } else request.log.info({ code: mapped.code }, "request rejected");
    return sendProblem(request, reply, mapped);
  });
}
