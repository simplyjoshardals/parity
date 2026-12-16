// Spike 3F (T0b.6, scenario 9): the proxy setting. Two halves, neither needs a database or Docker.
//   1. parseTrustProxy: what is accepted, and that anything that trusts everyone is refused.
//   2. What Fastify's `request.ip` and the 3C login limiter do with each accepted setting, with the
//      proxy's address and the headers it adds set by hand through `inject()`. The same thing through
//      the real Caddy is proxy.stack.test.ts.
import Fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { registerAuthRateLimit, type AuthRateLimitOptions } from "../src/rate-limit.js";
import {
  describeTrustProxyProblem,
  parseTrustProxy,
  toFastifyTrustProxy,
  type TrustProxyProblem,
} from "../src/trust-proxy.js";

describe("parseTrustProxy: accepted values", () => {
  it.each([undefined, "", "   ", "off", "OFF", " off "])("reads %j as no proxy", (raw) => {
    expect(parseTrustProxy(raw)).toEqual({ ok: true, trust: { kind: "off" } });
  });

  it("reads addresses and ranges, in order, lower-cased, without duplicates", () => {
    expect(parseTrustProxy("172.16.0.0/12, 10.0.0.5,10.0.0.5 , FD00::/8, fc00::/7")).toEqual({
      ok: true,
      trust: {
        kind: "addresses",
        addresses: ["172.16.0.0/12", "10.0.0.5", "fd00::/8", "fc00::/7"],
      },
    });
  });

  it("accepts a single loopback address, which is what a proxy on the same machine looks like", () => {
    expect(parseTrustProxy("127.0.0.1")).toEqual({
      ok: true,
      trust: { kind: "addresses", addresses: ["127.0.0.1"] },
    });
  });
});

describe("parseTrustProxy: refused values", () => {
  const cases: readonly (readonly [string, TrustProxyProblem, number])[] = [
    // Everything that would believe any caller.
    ["true", "trusts_everyone", 1],
    ["TRUE", "trusts_everyone", 1],
    ["*", "trusts_everyone", 1],
    ["all", "trusts_everyone", 1],
    ["0.0.0.0/0", "trusts_everyone", 1],
    ["::/0", "trusts_everyone", 1],
    ["0.0.0.0", "trusts_everyone", 1],
    ["::", "trusts_everyone", 1],
    ["4.0.0.0/7", "trusts_everyone", 1],
    ["fd00::/6", "trusts_everyone", 1],
    ["10.0.0.5, *", "trusts_everyone", 2],
    // A hop count: Fastify ignores it, so it is refused instead of silently doing nothing.
    ["1", "hop_count_unsupported", 1],
    ["2", "hop_count_unsupported", 1],
    ["0", "hop_count_unsupported", 1],
    ["99999999999999999999", "hop_count_unsupported", 1],
    // Words and shapes that are not understood.
    ["false", "not_understood", 1],
    ["nginx", "not_understood", 1],
    ["-1", "not_understood", 1],
    ["1e3", "not_understood", 1],
    ["1.5", "not_an_address", 1],
    ["10.0.0.256", "not_an_address", 1],
    ["10.0.0.0/33", "not_an_address", 1],
    ["fd00::/129", "not_an_address", 1],
    ["10.0.0.0/", "not_an_address", 1],
    ["10.0.0.0/x", "not_an_address", 1],
    ["fe80::1%eth0", "not_an_address", 1],
    ["1, 10.0.0.1", "not_an_address", 1],
    // List mistakes.
    ["10.0.0.5,", "empty_entry", 2],
    [",10.0.0.5", "empty_entry", 1],
    ["10.0.0.5,,10.0.0.6", "empty_entry", 2],
  ];

  it.each(cases)("refuses %j as %s (entry %i)", (raw, problem, position) => {
    expect(parseTrustProxy(raw)).toEqual({ ok: false, problem, position });
  });

  it("never echoes the value in its message", () => {
    for (const [raw, problem, position] of cases) {
      const message = describeTrustProxyProblem(problem, position, "SPIKE_3F_TRUST_PROXY");
      expect(message).toContain("SPIKE_3F_TRUST_PROXY");
      if (raw.trim() !== "" && raw.length > 3) expect(message).not.toContain(raw);
    }
  });
});

describe("toFastifyTrustProxy", () => {
  it("maps each kind to what Fastify takes, and never to `true` or a number", () => {
    expect(toFastifyTrustProxy({ kind: "off" })).toBe(false);
    expect(toFastifyTrustProxy({ kind: "addresses", addresses: ["10.0.0.0/8"] })).toEqual([
      "10.0.0.0/8",
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// What `request.ip` is, with the proxy set by hand. 172.19.0.1 is the address the API saw Caddy at in
// the 3D run (RESULT.md); 198.51.100.x and 203.0.113.x are documentation addresses for callers.
// ---------------------------------------------------------------------------------------------
const PROXY = "172.19.0.1";

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function ipSeenBy(
  setting: string | undefined,
  request: { readonly from: string; readonly forwardedFor?: string },
): Promise<string> {
  const parsed = parseTrustProxy(setting);
  if (!parsed.ok) throw new Error("the setting under test must be valid");
  const instance = Fastify({ trustProxy: toFastifyTrustProxy(parsed.trust) });
  instance.get("/ip", async (incoming) => ({ ip: incoming.ip }));
  app = instance;
  const response = await instance.inject({
    method: "GET",
    url: "/ip",
    remoteAddress: request.from,
    ...(request.forwardedFor !== undefined && {
      headers: { "x-forwarded-for": request.forwardedFor },
    }),
  });
  return (response.json() as { ip: string }).ip;
}

describe("request.ip behind a named proxy", () => {
  it("off: the address that connected, whatever the header says", async () => {
    expect(await ipSeenBy("off", { from: PROXY, forwardedFor: "198.51.100.7" })).toBe(PROXY);
  });

  it("addresses: the client address the proxy appended, not the one the client claimed", async () => {
    // Caddy overwrites an incoming X-Forwarded-For for a client it does not trust (measured in the
    // stack test), so normally there is one entry. If a client's own entry did survive, the proxy's
    // entry is the LAST one, and the last untrusted one is what Fastify reads.
    expect(await ipSeenBy("172.16.0.0/12", { from: PROXY, forwardedFor: "198.51.100.7" })).toBe(
      "198.51.100.7",
    );
    expect(
      await ipSeenBy("172.16.0.0/12", { from: PROXY, forwardedFor: "6.6.6.6, 198.51.100.7" }),
    ).toBe("198.51.100.7");
  });

  it("addresses: believes the header only from the listed proxy", async () => {
    expect(await ipSeenBy("172.16.0.0/12", { from: PROXY, forwardedFor: "198.51.100.7" })).toBe(
      "198.51.100.7",
    );
    expect(
      await ipSeenBy("172.16.0.0/12", { from: "203.0.113.9", forwardedFor: "198.51.100.7" }),
    ).toBe("203.0.113.9");
  });

  it("addresses: an IPv4 proxy that connects as an IPv4-mapped IPv6 address is still the proxy", async () => {
    // A server listening on `::` shows IPv4 peers as `::ffff:a.b.c.d`.
    expect(
      await ipSeenBy("172.16.0.0/12", { from: `::ffff:${PROXY}`, forwardedFor: "198.51.100.7" }),
    ).toBe("198.51.100.7");
  });

  it("PINNED: a numeric trustProxy trusts nothing in Fastify 5.12.8, so it is no better than off", async () => {
    // lib/request.js turns a number into "trust no one", because a count cannot validate the peer, and
    // the typings (`trustProxy?: boolean | string | string[] | function`) no longer list a number.
    // This is why the parser refuses a number. If a Fastify upgrade changes this, this test fails and
    // the decision in trust-proxy.ts is worth revisiting.
    // Fastify's own types already refuse a number, so the cast is deliberate: it is the only way to ask.
    const instance = Fastify({ trustProxy: 1 } as unknown as FastifyServerOptions);
    instance.get("/ip", async (incoming) => ({ ip: incoming.ip }));
    app = instance;
    const response = await instance.inject({
      method: "GET",
      url: "/ip",
      remoteAddress: PROXY,
      headers: { "x-forwarded-for": "198.51.100.7" },
    });
    expect((response.json() as { ip: string }).ip).toBe(PROXY);
  });
});

// ---------------------------------------------------------------------------------------------
// The 3C limiter, counting that address.
// ---------------------------------------------------------------------------------------------
const BASE = "/api/auth";
const LIMITS: AuthRateLimitOptions = {
  strict: { max: 3, windowMs: 60_000 },
  relaxed: { max: 10, windowMs: 60_000 },
  relaxedPaths: ["/get-session", "/sign-out"],
};

async function limited(setting: string): Promise<FastifyInstance> {
  const parsed = parseTrustProxy(setting);
  if (!parsed.ok) throw new Error("the setting under test must be valid");
  const instance = Fastify({ trustProxy: toFastifyTrustProxy(parsed.trust) });
  const config = await registerAuthRateLimit(instance, {
    origin: "http://localhost:8081",
    basePath: BASE,
    options: LIMITS,
  });
  instance.route({
    method: ["GET", "POST"],
    url: `${BASE}/*`,
    config,
    handler: async (_request, reply) => reply.code(401).send({ code: "INVALID_EMAIL_OR_PASSWORD" }),
  });
  app = instance;
  return instance;
}

async function signIn(
  instance: FastifyInstance,
  from: string,
  forwardedFor: string,
): Promise<number> {
  const response = await instance.inject({
    method: "POST",
    url: `${BASE}/sign-in/email`,
    remoteAddress: from,
    headers: { "x-forwarded-for": forwardedFor },
    payload: { email: "a@example.com", password: "wrong" },
  });
  return response.statusCode;
}

describe("the login limiter behind a named proxy (scenario 9)", () => {
  it("with no proxy named, every caller behind Caddy shares one bucket (what 3D saw)", async () => {
    const instance = await limited("off");
    const statuses: number[] = [];
    for (const client of ["198.51.100.1", "198.51.100.2", "198.51.100.3", "198.51.100.4"]) {
      statuses.push(await signIn(instance, PROXY, client));
    }
    // Four different people, one budget of three: the fourth is refused for what the others did.
    expect(statuses).toEqual([401, 401, 401, 429]);
  });

  it("with the proxy named, callers have their own buckets, and rotating the header does not escape one", async () => {
    const instance = await limited("172.16.0.0/12");

    // One caller tries to dodge the limit by changing the header it sends. Behind the proxy the
    // entry that counts is the one the proxy appended, which the caller cannot choose.
    const statuses: number[] = [];
    for (const claimed of ["1.1.1.1", "2.2.2.2", "3.3.3.3", "4.4.4.4", "5.5.5.5"]) {
      statuses.push(await signIn(instance, PROXY, `${claimed}, 198.51.100.7`));
    }
    expect(statuses).toEqual([401, 401, 401, 429, 429]);

    // Somebody else, behind the same proxy, is not affected.
    expect(await signIn(instance, PROXY, "198.51.100.8")).toBe(401);
  });

  it("naming the proxy also holds against a caller that skips the proxy and rotates the header", async () => {
    const instance = await limited("172.16.0.0/12");
    const statuses: number[] = [];
    for (const claimed of ["1.1.1.1", "2.2.2.2", "3.3.3.3", "4.4.4.4"]) {
      statuses.push(await signIn(instance, "203.0.113.9", claimed));
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
  });

  it("answers the contract's RATE_LIMITED with Retry-After once the limit is hit", async () => {
    const instance = await limited("172.16.0.0/12");
    for (let attempt = 0; attempt < 3; attempt += 1) await signIn(instance, PROXY, "198.51.100.7");
    const response = await instance.inject({
      method: "POST",
      url: `${BASE}/sign-in/email`,
      remoteAddress: PROXY,
      headers: { "x-forwarded-for": "198.51.100.7" },
      payload: {},
    });
    expect(response.statusCode).toBe(429);
    expect(response.json()).toMatchObject({ code: "RATE_LIMITED" });
    expect(Number(response.headers["retry-after"])).toBeGreaterThan(0);
  });
});
