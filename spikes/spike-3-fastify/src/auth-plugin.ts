// Spike 3B (scenario 3, core): Better Auth mounted in Fastify, and one protected route.
//   /api/auth/*   the catch-all that hands every request to `auth.handler` (sign-up, sign-in,
//                 sign-out, get-session ... all owned by the library). The prefix is `basePath`.
//   /api/v1/me    reads the session through `auth.api.getSession` and answers 401 without one.
//   /api/v1/spike/admin-only   3C's demonstration of the role check: ADMIN only (access.ts).
//
// Like the 3A webhook plugin this is NOT wrapped in `fastify-plugin`: it owns its routes and
// decorates nothing, so Fastify's default encapsulation is what we want. T1.1 turns the session
// lookup into the `Actor` hook (ARCHITECTURE.md 3.4); the spike only proves the lookup works.
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { authorize, type Actor, type Role } from "./access.js";
import { DEFAULT_BASE_PATH, assertBasePath, type Auth } from "./auth.js";
import { sendFetchResponse, toFetchRequest } from "./fetch-bridge.js";
import {
  DEFAULT_AUTH_RATE_LIMIT,
  registerAuthRateLimit,
  type AuthRateLimitOptions,
} from "./rate-limit.js";

export type AuthPluginOptions = {
  readonly auth: Auth;
  /** The same origin Better Auth was configured with, for example `http://localhost:4000`. */
  readonly baseURL: string;
  /** Must be the `basePath` Better Auth was created with. Default `/api/auth`. */
  readonly basePath?: string;
  /** The limit on the catch-all (rate-limit.ts). Default: the placeholder figures. `false` turns it off, for tests of something else. */
  readonly rateLimit?: AuthRateLimitOptions | false;
};

export const authPlugin: FastifyPluginAsync<AuthPluginOptions> = async (app, options) => {
  const origin = new URL(options.baseURL).origin;
  const basePath = options.basePath ?? DEFAULT_BASE_PATH;
  assertBasePath(basePath);
  // A prefix that differs from the library's gives a 404 from the library on every request, which
  // looks like a routing bug. Refuse to start instead.
  const configured = options.auth.options.basePath ?? DEFAULT_BASE_PATH;
  if (configured !== basePath) {
    throw new Error("The auth plugin base path differs from the one Better Auth was created with.");
  }

  const limit =
    options.rateLimit === false
      ? {}
      : await registerAuthRateLimit(app, {
          origin,
          basePath,
          options: options.rateLimit ?? DEFAULT_AUTH_RATE_LIMIT,
        });

  app.route({
    method: ["GET", "POST"],
    url: `${basePath}/*`,
    config: limit,
    handler: async (request, reply) => {
      const response = await options.auth.handler(toFetchRequest(request, origin));
      return sendFetchResponse(reply, response);
    },
  });

  /** Reads the session, applies `authorize`, and answers the denial itself. Same bare shape as the 3A webhook plugin: the real handler answers problem+json (T1.3). */
  const route =
    (
      minimum: Role | undefined,
      handler: (actor: Actor, request: FastifyRequest, reply: FastifyReply) => unknown,
    ) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      const session = await options.auth.api.getSession({
        headers: fromNodeHeaders(request.headers),
      });
      const access = authorize(session, minimum);
      if (!access.ok) return reply.code(access.status).send({ code: access.code });
      return handler(access.actor, request, reply);
    };

  // Named fields only. The session object also carries the session token, and the guide's
  // `reply.send(session)` would hand it to the page's JavaScript, which the HttpOnly cookie exists to prevent.
  app.get(
    "/api/v1/me",
    route(undefined, (actor, _request, reply) => reply.send(actor)),
  );

  app.get(
    "/api/v1/spike/admin-only",
    route("ADMIN", (actor, _request, reply) => reply.send({ ok: true, role: actor.role })),
  );
};
