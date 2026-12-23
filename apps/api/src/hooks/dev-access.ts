import type { onRequestAsyncHookHandler } from "fastify";
import { ProblemError } from "../problem.js";

// TEMPORARY (T0.8). There is no sign-in yet, so there is nobody to authorise. Until Better Auth
// arrives (T1.x) a protected route is either refused for everyone or, in development only, open
// with a warning. This file is replaced by real actor resolution; routes keep calling the same
// `requireAccess` hook, so they do not change when it is.

/**
 * An `onRequest` hook, because Fastify validates a route's schemas before `preHandler`: a later
 * hook would tell a stranger what is wrong with their query instead of answering 401.
 */
export type RequireAccess = onRequestAsyncHookHandler;

export type DevAccessOptions = {
  /** From ALLOW_UNAUTHENTICATED_DEV. config.ts refuses it in production. */
  readonly allowUnauthenticatedDev: boolean;
};

export function createRequireAccess(options: DevAccessOptions): RequireAccess {
  return async (request) => {
    if (options.allowUnauthenticatedDev) {
      // Every request, not only the first: this must be impossible to forget about.
      request.log.warn(
        { flag: "ALLOW_UNAUTHENTICATED_DEV" },
        "request allowed without authentication (development flag is on)",
      );
      return;
    }
    throw new ProblemError("UNAUTHENTICATED");
  };
}
