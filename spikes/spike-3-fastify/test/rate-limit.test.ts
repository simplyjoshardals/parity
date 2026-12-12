// Spike 3C (T0b.3): the login rate limit in front of the Better Auth catch-all, with no database. The
// Better Auth handler is replaced by a stand-in that always answers 401, because what is under test is
// the limiter: which address it counts, which endpoint it treats as strict, and what it answers.
// The same limiter in front of the real library is in auth.limits.db.test.ts.
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { Auth } from "../src/auth.js";
import { authPlugin } from "../src/auth-plugin.js";
import { classifyAuthPath, type AuthRateLimitOptions } from "../src/rate-limit.js";

const ORIGIN = "http://localhost:4000";
const BASE = "/api/auth";
const OPTIONS: AuthRateLimitOptions = {
  strict: { max: 3, windowMs: 60_000 },
  relaxed: { max: 10, windowMs: 60_000 },
  relaxedPaths: ["/get-session", "/sign-out"],
};

/**
 * Only what authPlugin touches. Cast through unknown on purpose: building a real Auth needs a
 * database client, and nothing here may reach one.
 */
function standInAuth(): Auth {
  const stand = {
    options: { basePath: BASE },
    handler: async () =>
      new Response(JSON.stringify({ code: "INVALID_EMAIL_OR_PASSWORD" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    api: { getSession: async () => null },
  };
  return stand as unknown as Auth;
}

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function build(
  rateLimit: AuthRateLimitOptions | false = OPTIONS,
  trustProxy = false,
): Promise<FastifyInstance> {
  const instance = Fastify({ trustProxy });
  await instance.register(authPlugin, { auth: standInAuth(), baseURL: ORIGIN, rateLimit });
  app = instance;
  return instance;
}

const signIn = (
  instance: FastifyInstance,
  options: { url?: string; remoteAddress?: string; forwardedFor?: string } = {},
) =>
  instance.inject({
    method: "POST",
    url: options.url ?? `${BASE}/sign-in/email`,
    remoteAddress: options.remoteAddress ?? "10.0.0.1",
    headers: {
      origin: ORIGIN,
      ...(options.forwardedFor ? { "x-forwarded-for": options.forwardedFor } : {}),
    },
    payload: { email: "a@x.com", password: "wrong" },
  });

describe("classifyAuthPath (pure)", () => {
  const classify = (url: string) => classifyAuthPath(url, ORIGIN, BASE, OPTIONS.relaxedPaths);

  it("treats only the listed endpoints as relaxed", () => {
    expect(classify(`${BASE}/get-session`)).toBe("relaxed");
    expect(classify(`${BASE}/sign-out`)).toBe("relaxed");
    expect(classify(`${BASE}/get-session?disableCookieCache=true`)).toBe("relaxed");
  });

  it("treats sign-in, sign-up and every unknown endpoint as strict", () => {
    for (const path of [
      "/sign-in/email",
      "/sign-up/email",
      "/change-password",
      "/some-endpoint-nobody-listed",
    ]) {
      expect(classify(`${BASE}${path}`), path).toBe("strict");
    }
  });

  it("reads the path the way the bridge does, so a dot segment cannot hide an endpoint", () => {
    expect(classify(`${BASE}/./sign-in/email`)).toBe("strict");
    expect(classify(`${BASE}/x/../get-session`)).toBe("relaxed"); // the bridge sends /api/auth/get-session
    expect(classify(`${BASE}/./get-session`)).toBe("relaxed");
  });

  it("falls back to strict for anything it cannot place", () => {
    expect(classify("/api/v1/me")).toBe("strict");
    expect(classify("/api/authx/get-session")).toBe("strict");
    expect(classify(BASE)).toBe("strict");
  });
});

describe("the limiter in front of the catch-all", () => {
  it("lets the first N sign-in attempts through and answers RATE_LIMITED with Retry-After after that", async () => {
    const instance = await build();
    for (let i = 0; i < 3; i++) expect((await signIn(instance)).statusCode).toBe(401);

    const limited = await signIn(instance);
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ code: "RATE_LIMITED" });
    const retryAfter = Number(limited.headers["retry-after"]);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(limited.json<{ retryAfterSeconds: number }>().retryAfterSeconds).toBe(retryAfter);
  });

  it("counts every strict endpoint in one bucket, so sign-up cannot be used to guess around sign-in", async () => {
    const instance = await build();
    await signIn(instance, { url: `${BASE}/sign-up/email` });
    await signIn(instance, { url: `${BASE}/sign-in/email` });
    await signIn(instance, { url: `${BASE}/forget-password` });
    expect((await signIn(instance)).statusCode).toBe(429);
  });

  it("keeps the relaxed bucket apart: exhausting sign-in does not block get-session", async () => {
    const instance = await build();
    for (let i = 0; i < 4; i++) await signIn(instance);
    expect((await signIn(instance)).statusCode).toBe(429);
    const session = await instance.inject({
      method: "GET",
      url: `${BASE}/get-session`,
      remoteAddress: "10.0.0.1",
    });
    expect(session.statusCode).toBe(401); // the stand-in's answer, not 429
  });

  it("gives get-session its own, larger budget, and then limits it too", async () => {
    const instance = await build();
    const get = () =>
      instance.inject({ method: "GET", url: `${BASE}/get-session`, remoteAddress: "10.0.0.1" });
    for (let i = 0; i < 10; i++) expect((await get()).statusCode).toBe(401);
    expect((await get()).statusCode).toBe(429);
  });

  it("cannot be dodged with a dot segment, a query string or an unlisted endpoint", async () => {
    const instance = await build();
    await signIn(instance, { url: `${BASE}/sign-in/email` });
    await signIn(instance, { url: `${BASE}/./sign-in/email` });
    await signIn(instance, { url: `${BASE}/sign-in/email?x=1` });
    expect((await signIn(instance, { url: `${BASE}/./sign-in/email` })).statusCode).toBe(429);
    expect((await signIn(instance, { url: `${BASE}/a-new-endpoint` })).statusCode).toBe(429);
  });

  it("counts per socket address: another address has its own budget", async () => {
    const instance = await build();
    for (let i = 0; i < 4; i++) await signIn(instance, { remoteAddress: "10.0.0.1" });
    expect((await signIn(instance, { remoteAddress: "10.0.0.1" })).statusCode).toBe(429);
    expect((await signIn(instance, { remoteAddress: "10.0.0.2" })).statusCode).toBe(401);
  });

  it("ignores X-Forwarded-For while trustProxy is off, so changing the header does not escape the limit", async () => {
    const instance = await build();
    const results: number[] = [];
    for (let i = 0; i < 8; i++) {
      results.push((await signIn(instance, { forwardedFor: `203.0.113.${i}` })).statusCode);
    }
    expect(results).toEqual([401, 401, 401, 429, 429, 429, 429, 429]);
  });

  it("DOES follow X-Forwarded-For when trustProxy is true: why T0b.6 must name the proxy, not trust everyone", async () => {
    const instance = await build(OPTIONS, true);
    const results: number[] = [];
    for (let i = 0; i < 8; i++) {
      results.push((await signIn(instance, { forwardedFor: `203.0.113.${i}` })).statusCode);
    }
    expect(results.every((status) => status === 401)).toBe(true);
  });

  it("does nothing when switched off", async () => {
    const instance = await build(false);
    for (let i = 0; i < 12; i++) expect((await signIn(instance)).statusCode).toBe(401);
  });
});
