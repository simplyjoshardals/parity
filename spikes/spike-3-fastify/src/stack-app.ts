// Spike 3D (T0b.4): the app behind Caddy. It is the 3B/3C auth plugin (sign-in, `/api/v1/me`) plus ONE
// spike-only route, `/api/v1/spike/proxy-info`, which says what the API sees of a request that came
// through the proxy. It is not a contract route and nothing imports it.
//
// What is deliberately NOT here:
//   - `trustProxy`. It stays at Fastify's default (off), so `request.ip` is the address of whatever
//     connected to the API. Behind Caddy that is Caddy, not the browser. Naming the proxy is T0b.6
//     (RESULT.md 3C: with `trustProxy: true` a rotating X-Forwarded-For escapes the limiter).
//   - The login rate limit. 3C proved it, and behind Caddy every caller shares Caddy's address until
//     T0b.6, so repeated runs of the stack test would hit 429 for a reason that is not under test.
import { fromNodeHeaders } from "better-auth/node";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { authorize } from "./access.js";
import type { Auth } from "./auth.js";
import { authPlugin } from "./auth-plugin.js";

export type StackAppOptions = {
  readonly auth: Auth;
  /** The origin the browser sees (Caddy), the same one Better Auth was created with. */
  readonly publicOrigin: string;
  readonly logger?: boolean;
};

export type ProxyInfo = {
  /** `request.ip`: with `trustProxy` off, the address that opened the connection to the API. */
  readonly ip: string;
  readonly forwardedFor: string | null;
  readonly forwardedProto: string | null;
  readonly forwardedHost: string | null;
  /** The Host header as the API received it (Caddy passes the browser's through). */
  readonly host: string | null;
};

/** Node gives a repeated header as an array. The route reports it as one string either way. */
function headerText(request: FastifyRequest, name: string): string | null {
  const value = request.headers[name];
  if (value === undefined) return null;
  return Array.isArray(value) ? value.join(", ") : value;
}

export async function buildStackApp(options: StackAppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? false });

  await app.register(authPlugin, {
    auth: options.auth,
    baseURL: options.publicOrigin,
    rateLimit: false,
  });

  // Signed-in callers only, like every other route here: an observation route is still a route, and
  // "no route accepts a request that the API's policy would deny" is the spike's pass criterion.
  // It names its fields one by one, so a cookie or an Authorization header can never be echoed.
  app.get("/api/v1/spike/proxy-info", async (request, reply) => {
    const session = await options.auth.api.getSession({
      headers: fromNodeHeaders(request.headers),
    });
    const access = authorize(session);
    if (!access.ok) return reply.code(access.status).send({ code: access.code });
    const info: ProxyInfo = {
      ip: request.ip,
      forwardedFor: headerText(request, "x-forwarded-for"),
      forwardedProto: headerText(request, "x-forwarded-proto"),
      forwardedHost: headerText(request, "x-forwarded-host"),
      host: headerText(request, "host"),
    };
    return reply.send(info);
  });

  return app;
}
