import type { FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
} from "fastify-type-provider-zod";
import { fieldErrorsFrom, type IssueLike } from "../field-errors.js";
import {
  buildProblem,
  PROBLEM_CONTENT_TYPE,
  PROBLEMS,
  ProblemError,
  type FieldError,
  type ProblemCode,
} from "../problem.js";

// The one place an error becomes an HTTP response: always problem+json, always with a `code` and
// the correlation id, never a stack trace or an exception message.

export type MappedProblem = {
  readonly code: ProblemCode;
  readonly detail?: string;
  readonly errors?: readonly FieldError[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** One of the type provider's validation items, as far as this file reads it. */
type ValidationItem = {
  readonly instancePath: string;
  readonly keyword: string;
  readonly message?: string | undefined;
  readonly params: Readonly<Record<string, unknown>>;
};

/** "/items/1/recordId" becomes ["items", 1, "recordId"], so field-errors.ts can write its notation. */
function pathSegments(instancePath: string): (string | number)[] {
  return instancePath
    .split("/")
    .filter((segment) => segment !== "")
    .map((segment) => (/^\d+$/.test(segment) ? Number(segment) : segment));
}

/** What a custom Zod check attached with `addIssue({ params })`. The provider nests it one level. */
function customParams(item: ValidationItem): Record<string, unknown> {
  const params = item.params["params"];
  return isRecord(params) ? params : {};
}

function toIssue(item: ValidationItem): IssueLike {
  const keys = item.params["keys"];
  const { fieldCode } = customParams(item);
  return {
    path: pathSegments(item.instancePath),
    code: item.keyword,
    message: item.message ?? "Invalid value.",
    ...(Array.isArray(keys) && { keys: keys.filter((key) => typeof key === "string") }),
    ...(typeof fieldCode === "string" && { fieldCode }),
  };
}

function validationProblem(items: readonly ValidationItem[], context: unknown): MappedProblem {
  const isQuery = context === "querystring";
  const where = isQuery ? "query" : typeof context === "string" ? context : "body";
  // A custom check may word the whole problem, but only when it is the sole failure.
  const [first, ...others] = items;
  const own = first && others.length === 0 ? customParams(first)["problemDetail"] : undefined;
  const fallback = isQuery ? "The query string did not pass validation." : undefined;
  const detail = typeof own === "string" ? own : fallback;
  return {
    code: "VALIDATION_FAILED",
    ...(detail !== undefined && { detail }),
    errors: fieldErrorsFrom({ issues: items.map(toIssue) }, where),
  };
}

/** A multipart limit: more parts than the route accepts. */
function tooManyParts(path: string, code: string, message: string): MappedProblem {
  return {
    code: "VALIDATION_FAILED",
    detail: "The upload has more parts than allowed.",
    errors: [{ path, code, message }],
  };
}

/**
 * Decides which problem an error is. Anything unrecognised is INTERNAL_ERROR with the default
 * text, so an unexpected exception cannot leak its message.
 */
export function mapError(error: unknown): MappedProblem {
  if (error instanceof ProblemError) {
    return {
      code: error.code,
      detail: error.detail,
      ...(error.errors && { errors: error.errors }),
    };
  }
  // Anything thrown that is not an object (a string, undefined) tells us nothing we can trust. The
  // check also protects isResponseSerializationError, which throws on a primitive.
  if (!isRecord(error) || isResponseSerializationError(error)) return { code: "INTERNAL_ERROR" };
  if (hasZodFastifySchemaValidationErrors(error)) {
    return validationProblem(error.validation, error["validationContext"]);
  }

  const { code, statusCode } = error;
  // The codes of @fastify/multipart. No route uses it yet; the import slice (S3) will.
  switch (code) {
    case "FST_FILES_LIMIT":
      return tooManyParts("file", "TOO_MANY_FILES", "Send one file.");
    case "FST_FIELDS_LIMIT":
    case "FST_PARTS_LIMIT":
      return tooManyParts("body", "TOO_MANY_FIELDS", "Too many form fields.");
    case "FST_INVALID_MULTIPART_CONTENT_TYPE":
      return { code: "UNSUPPORTED_FILE_TYPE", detail: "Send the file as multipart/form-data." };
    case "FST_MP_PREMATURE_CLOSE":
    case "FST_PROTO_VIOLATION":
      return { code: "VALIDATION_FAILED", detail: "The upload could not be read." };
  }
  // By status, so FST_REQ_FILE_TOO_LARGE and an over-limit body land in the same place.
  if (statusCode === 413) return { code: "FILE_TOO_LARGE" };
  if (statusCode === 415) return { code: "UNSUPPORTED_FILE_TYPE" };
  // Fastify's own body-parsing failures (invalid JSON, empty JSON body, bad content length).
  if (statusCode === 400 && typeof code === "string" && code.startsWith("FST_ERR_CTP_")) {
    return { code: "VALIDATION_FAILED", detail: "The request body could not be read." };
  }
  return { code: "INTERNAL_ERROR" };
}

function sendProblem(
  request: FastifyRequest,
  reply: FastifyReply,
  mapped: MappedProblem,
): FastifyReply {
  const problem = buildProblem({
    code: mapped.code,
    correlationId: request.id,
    detail: mapped.detail,
    errors: mapped.errors,
  });
  // A 413 goes out while the client may still be sending. Closing the connection makes it stop.
  if (problem.status === 413) reply.header("connection", "close");
  return reply.code(problem.status).type(PROBLEM_CONTENT_TYPE).send(problem);
}

export const errorsPlugin = fp(
  async (app) => {
    app.setNotFoundHandler((request, reply) => sendProblem(request, reply, { code: "NOT_FOUND" }));

    app.setErrorHandler((error, request, reply) => {
      const mapped = mapError(error);
      const { status } = PROBLEMS[mapped.code];

      if (error instanceof ProblemError) {
        request.log[status >= 500 ? "warn" : "info"]({ code: mapped.code }, "problem response");
      } else if (mapped.code === "INTERNAL_ERROR") {
        // The only place the real error is recorded. It goes to the log, never to the caller.
        const badResponse = isRecord(error) && isResponseSerializationError(error);
        request.log.error(
          { err: error },
          badResponse ? "the response did not match its schema" : "unhandled error",
        );
      } else {
        const cause = isRecord(error) && typeof error["code"] === "string" ? error["code"] : null;
        request.log.info({ code: mapped.code, cause }, "request rejected");
      }

      return sendProblem(request, reply, mapped);
    });
  },
  { name: "parity-errors" },
);
