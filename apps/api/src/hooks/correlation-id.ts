import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import fp from "fastify-plugin";

// The correlation id ties one request to its log lines, its error body and (later) its job
// payloads and audit rows (BACKEND_CONTRACT.md section 1). It is accepted from the caller, so it
// is external input: it must be short and made of safe characters before it goes into a log.

export const CORRELATION_ID_HEADER = "x-correlation-id";

const VALID_ID = /^[A-Za-z0-9._-]{1,64}$/;

export function generateCorrelationId(): string {
  return `c-${randomBytes(4).toString("hex")}`;
}

/** The caller's id if it is well formed, otherwise a fresh one. Never throws. */
export function resolveCorrelationId(header: string | readonly string[] | undefined): string {
  if (typeof header === "string" && VALID_ID.test(header)) return header;
  return generateCorrelationId();
}

/**
 * Passed to Fastify as `genReqId`. It has to be a server option, not a hook: Fastify builds the
 * request's logger around the id before any hook runs.
 */
export function genReqId(request: IncomingMessage): string {
  return resolveCorrelationId(request.headers[CORRELATION_ID_HEADER]);
}

/** Echoes the id on every response, including 404s and errors. */
export const correlationIdHook = fp(
  async (app) => {
    app.addHook("onRequest", async (request, reply) => {
      reply.header("X-Correlation-Id", request.id);
    });
  },
  { name: "parity-correlation-id" },
);
