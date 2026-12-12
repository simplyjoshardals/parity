// Spike 3B (scenario 3, core): Better Auth mounted in Fastify, and one protected route.
//   /api/auth/*   the catch-all that hands every request to `auth.handler` (sign-up, sign-in,
//                 sign-out, get-session ... all owned by the library).
//   /api/v1/me    reads the session through `auth.api.getSession` and answers 401 without one.
//
// Like the 3A webhook plugin this is NOT wrapped in `fastify-plugin`: it owns its routes and
// decorates nothing, so Fastify's default encapsulation is what we want. T1.1 turns the session
// lookup into the `Actor` hook (ARCHITECTURE.md 3.4); the spike only proves the lookup works.
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyPluginAsync } from "fastify";
import type { Auth } from "./auth.js";
import { sendFetchResponse, toFetchRequest } from "./fetch-bridge.js";

export type AuthPluginOptions = {
  readonly auth: Auth;
  /** The same origin Better Auth was configured with, for example `http://localhost:4000`. */
  readonly baseURL: string;
};

export const authPlugin: FastifyPluginAsync<AuthPluginOptions> = async (app, options) => {
  const origin = new URL(options.baseURL).origin;

  app.route({
    method: ["GET", "POST"],
    url: "/api/auth/*",
    handler: async (request, reply) => {
      const response = await options.auth.handler(toFetchRequest(request, origin));
      return sendFetchResponse(reply, response);
    },
  });

  app.get("/api/v1/me", async (request, reply) => {
    const session = await options.auth.api.getSession({
      headers: fromNodeHeaders(request.headers),
    });
    if (!session) {
      // Same bare shape as the 3A webhook plugin. The real handler answers problem+json (T1.3).
      return reply.code(401).send({ code: "UNAUTHENTICATED" });
    }
    // Named fields only. The session object also carries the session token, and the guide's
    // `reply.send(session)` would hand it to the page's JavaScript, which the HttpOnly cookie exists to prevent.
    const { id, name, email } = session.user;
    return reply.send({ id, name, email });
  });
};
