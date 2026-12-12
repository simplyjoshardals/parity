// Spike 3C (T0b.3): the login rate limit, with `@fastify/rate-limit`, on the one catch-all route that
// hands every request to Better Auth. Better Auth's own limiter is switched off (auth.ts) because
// RESULT.md (3C) measured three faults in it: it keys on the X-Forwarded-For header only (the bridge
// never gives it the socket address), so a caller who changes that header escapes the limit and a
// caller who sends none shares one bucket with everybody; it answers `{ message }` with
// `X-Retry-After`, not the contract's `RATE_LIMITED` with `Retry-After`; and it is on in production
// only. This one keys on Fastify's `request.ip`, which follows `trustProxy` (T0b.6) and nothing else.
//
// Fail closed on the path: one catch-all serves every endpoint, so the limit depends on which endpoint
// was called. Only the endpoints listed in `relaxedPaths` get the relaxed rule. Everything else,
// including an endpoint this spike never heard of, gets the strict one. The path is read the way the
// bridge reads it (`new URL(origin + request.url).pathname`), because that is what Better Auth routes
// on: `/api/auth/./sign-in/email` reaches the sign-in endpoint (measured), and a limiter that read the
// raw string would see a different, unknown path.
import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance, FastifyRequest } from "fastify";

export type LimitRule = {
  readonly max: number;
  /** Milliseconds. One window for both rules, so a bucket never has two clocks. */
  readonly windowMs: number;
};

export type AuthRateLimitOptions = {
  readonly strict: LimitRule;
  readonly relaxed: LimitRule;
  /** Paths below the base path that get the relaxed rule, for example `/get-session`. */
  readonly relaxedPaths: readonly string[];
};

/**
 * Placeholders, not measured figures: T1.4 sets the real ones. Strict is for anything that checks a
 * password or creates an account, relaxed for the two endpoints a signed-in page calls all the time.
 */
export const DEFAULT_AUTH_RATE_LIMIT: AuthRateLimitOptions = {
  strict: { max: 5, windowMs: 60_000 },
  relaxed: { max: 60, windowMs: 60_000 },
  relaxedPaths: ["/get-session", "/sign-out"],
};

export type Bucket = "strict" | "relaxed";

/** Pure, so the classification is testable without a server. */
export function classifyAuthPath(
  rawUrl: string,
  origin: string,
  basePath: string,
  relaxedPaths: readonly string[],
): Bucket {
  let pathname: string;
  try {
    pathname = new URL(`${origin}${rawUrl}`).pathname;
  } catch {
    return "strict";
  }
  if (!pathname.startsWith(`${basePath}/`)) return "strict";
  const rest = pathname.slice(basePath.length);
  return relaxedPaths.includes(rest) ? "relaxed" : "strict";
}

export type AuthRateLimitContext = {
  readonly origin: string;
  readonly basePath: string;
  readonly options: AuthRateLimitOptions;
};

/** Registers the limiter on `app` (no global effect) and returns the route config for the catch-all. */
export async function registerAuthRateLimit(app: FastifyInstance, context: AuthRateLimitContext) {
  const { options } = context;
  await app.register(rateLimit, { global: false });

  const bucketOf = (request: FastifyRequest): Bucket =>
    classifyAuthPath(request.url, context.origin, context.basePath, options.relaxedPaths);

  return {
    rateLimit: {
      max: (request: FastifyRequest) => options[bucketOf(request)].max,
      timeWindow: options.strict.windowMs,
      // One counter per caller address and bucket: failed sign-ins must not use up the budget of
      // get-session, and the other way round.
      keyGenerator: (request: FastifyRequest) => `${request.ip}|${bucketOf(request)}`,
      errorResponseBuilder: (_request: FastifyRequest, limit: { ttl: number }) => ({
        statusCode: 429,
        code: "RATE_LIMITED",
        retryAfterSeconds: Math.ceil(limit.ttl / 1000),
      }),
    },
  };
}
