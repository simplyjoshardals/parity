import type { FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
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

const MAX_FIELD_ERRORS = 50;

export type MappedProblem = {
  readonly code: ProblemCode;
  readonly detail?: string;
  readonly errors?: readonly FieldError[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** "/items/1/recordId" becomes "items[1].recordId", the notation of BACKEND_CONTRACT.md. */
function fieldPath(instancePath: string, extra: unknown): string {
  const segments = instancePath.split("/").filter((segment) => segment !== "");
  if (typeof extra === "string" && extra !== "") segments.push(extra);
  let path = "";
  for (const segment of segments) {
    if (/^\d+$/.test(segment)) path += `[${segment}]`;
    else path += path === "" ? segment : `.${segment}`;
  }
  return path === "" ? "body" : path;
}

/** One entry of Fastify's validation array (Ajv's shape) as a field error. */
function toFieldError(item: unknown): FieldError[] {
  if (!isRecord(item)) return [];
  const params = isRecord(item["params"]) ? item["params"] : {};
  const instancePath = typeof item["instancePath"] === "string" ? item["instancePath"] : "";
  return [
    {
      path: fieldPath(instancePath, params["missingProperty"] ?? params["additionalProperty"]),
      code: typeof item["keyword"] === "string" ? item["keyword"].toUpperCase() : "INVALID",
      message: typeof item["message"] === "string" ? item["message"] : "Invalid value.",
    },
  ];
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
  if (isRecord(error)) {
    const { code, statusCode, validation } = error;
    if (Array.isArray(validation)) {
      return {
        code: "VALIDATION_FAILED",
        errors: validation.flatMap(toFieldError).slice(0, MAX_FIELD_ERRORS),
      };
    }
    if (statusCode === 413) return { code: "FILE_TOO_LARGE" };
    if (statusCode === 415) return { code: "UNSUPPORTED_FILE_TYPE" };
    // Fastify's own body-parsing failures (invalid JSON, empty JSON body, bad content length).
    if (statusCode === 400 && typeof code === "string" && code.startsWith("FST_ERR_CTP_")) {
      return { code: "VALIDATION_FAILED", detail: "The request body could not be read." };
    }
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
        request.log.error({ err: error }, "unhandled error");
      } else {
        const cause = isRecord(error) && typeof error["code"] === "string" ? error["code"] : null;
        request.log.info({ code: mapped.code, cause }, "request rejected");
      }

      return sendProblem(request, reply, mapped);
    });
  },
  { name: "parity-errors" },
);
