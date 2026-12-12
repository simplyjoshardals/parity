// Spike 3C (T0b.3): "Better Auth rate limiting versus @fastify/rate-limit", on a real Postgres.
//   Part 1 measures Better Auth's own limiter (switched on here, off in auth.ts by default) and pins
//          the three faults that make it the wrong tool behind a proxy.
//   Part 2 runs the project's limiter (rate-limit.ts) in front of the real library.
// Better Auth's limiter keeps its counters in module memory, shared by every test in this file, so
// each test uses addresses and paths of its own. Skips itself unless SPIKE_3_DATABASE_URL is set.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAuth, type Auth } from "../src/auth.js";
import { authPlugin } from "../src/auth-plugin.js";
import { createSpikePrismaClient, type PrismaClient } from "../src/db.js";
import type { AuthRateLimitOptions } from "../src/rate-limit.js";
import { emptyAuthTables, readSpikeDatabaseUrl, rebuildAuthTables } from "./db-setup.js";

const databaseUrl = readSpikeDatabaseUrl();
const ORIGIN = "http://localhost:4000";
const SECRET = "spike-3c-test-secret-0123456789-abcdef";
const USER = { name: "Ada Analyst", email: "ada@example.com", password: "correct horse battery" };

describe.skipIf(databaseUrl === undefined)("rate limiting in front of Better Auth", () => {
  let prisma: PrismaClient;
  let app: FastifyInstance | undefined;

  beforeAll(async () => {
    prisma = createSpikePrismaClient(databaseUrl ?? "");
    await rebuildAuthTables(prisma);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await emptyAuthTables(prisma);
  });
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function start(
    auth: Auth,
    rateLimit: AuthRateLimitOptions | false,
  ): Promise<FastifyInstance> {
    const instance = Fastify();
    await instance.register(authPlugin, { auth, baseURL: ORIGIN, rateLimit });
    await instance.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN, "x-forwarded-for": "198.18.0.1" },
      payload: USER,
    });
    app = instance;
    return instance;
  }

  const wrongPassword = (
    instance: FastifyInstance,
    options: { remoteAddress?: string; forwardedFor?: string } = {},
  ) =>
    instance.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      remoteAddress: options.remoteAddress ?? "10.0.0.1",
      headers: {
        origin: ORIGIN,
        ...(options.forwardedFor ? { "x-forwarded-for": options.forwardedFor } : {}),
      },
      payload: { email: USER.email, password: "not the password" },
    });

  describe("part 1: Better Auth's own limiter (3 sign-ins per minute here)", () => {
    const builtIn = () =>
      createAuth({
        prisma,
        secret: SECRET,
        baseURL: ORIGIN,
        rateLimit: {
          enabled: true,
          window: 60,
          max: 100,
          customRules: { "/sign-in/email": { window: 60, max: 3 } },
        },
      });

    it("does limit, but answers { message } with X-Retry-After, not RATE_LIMITED with Retry-After", async () => {
      const instance = await start(builtIn(), false);
      const statuses: number[] = [];
      let limited: Awaited<ReturnType<typeof wrongPassword>> | undefined;
      for (let i = 0; i < 5; i++) {
        const response = await wrongPassword(instance, { forwardedFor: "203.0.113.10" });
        statuses.push(response.statusCode);
        if (response.statusCode === 429) limited = response;
      }
      expect(statuses).toEqual([401, 401, 401, 429, 429]);
      expect(limited?.json()).toEqual({ message: "Too many requests. Please try again later." });
      expect(limited?.headers["x-retry-after"]).toBe("60");
      expect(limited?.headers["retry-after"]).toBeUndefined();
    });

    it("is escaped by changing the X-Forwarded-For header, because it never sees the socket address", async () => {
      const instance = await start(builtIn(), false);
      const statuses: number[] = [];
      for (let i = 0; i < 8; i++) {
        statuses.push(
          (await wrongPassword(instance, { forwardedFor: `203.0.113.${100 + i}` })).statusCode,
        );
      }
      expect(statuses.every((status) => status === 401)).toBe(true);
    });

    it("puts every caller without that header into one bucket, whatever their socket address", async () => {
      const instance = await start(builtIn(), false);
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) {
        statuses.push(
          (await wrongPassword(instance, { remoteAddress: `10.9.8.${i + 1}` })).statusCode,
        );
      }
      expect(statuses).toEqual([401, 401, 401, 429]); // the fourth caller is a different address
    });
  });

  describe("part 2: the project's limiter (3 per minute here) in front of the real library", () => {
    const LIMIT: AuthRateLimitOptions = {
      strict: { max: 3, windowMs: 60_000 },
      relaxed: { max: 10, windowMs: 60_000 },
      relaxedPaths: ["/get-session", "/sign-out"],
    };
    const library = () => createAuth({ prisma, secret: SECRET, baseURL: ORIGIN });

    it("answers 429 RATE_LIMITED with Retry-After after three failed sign-ins from one address", async () => {
      const instance = await start(library(), LIMIT);
      // start() signed up once from another address; that address has its own budget.
      const statuses: number[] = [];
      let limited: Awaited<ReturnType<typeof wrongPassword>> | undefined;
      for (let i = 0; i < 4; i++) {
        const response = await wrongPassword(instance);
        statuses.push(response.statusCode);
        if (response.statusCode === 429) limited = response;
      }
      expect(statuses).toEqual([401, 401, 401, 429]);
      expect(limited?.json()).toMatchObject({ code: "RATE_LIMITED" });
      expect(Number(limited?.headers["retry-after"])).toBeGreaterThan(0);
    });

    it("is not escaped by changing X-Forwarded-For (trustProxy is off), nor by sending it with the right password", async () => {
      const instance = await start(library(), LIMIT);
      const statuses: number[] = [];
      for (let i = 0; i < 5; i++) {
        statuses.push(
          (await wrongPassword(instance, { forwardedFor: `203.0.113.${i}` })).statusCode,
        );
      }
      expect(statuses).toEqual([401, 401, 401, 429, 429]);

      const right = await instance.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        remoteAddress: "10.0.0.1",
        headers: { origin: ORIGIN, "x-forwarded-for": "203.0.113.200" },
        payload: { email: USER.email, password: USER.password },
      });
      expect(right.statusCode).toBe(429); // the correct password is limited too: a limit that stops guessing cannot tell
    });

    it("counts successful sign-ins in the same budget (a trade-off, recorded in RESULT.md)", async () => {
      const instance = await start(library(), LIMIT);
      const ok = () =>
        instance.inject({
          method: "POST",
          url: "/api/auth/sign-in/email",
          remoteAddress: "10.0.0.7",
          headers: { origin: ORIGIN },
          payload: { email: USER.email, password: USER.password },
        });
      expect([(await ok()).statusCode, (await ok()).statusCode, (await ok()).statusCode]).toEqual([
        200, 200, 200,
      ]);
      expect((await ok()).statusCode).toBe(429);
    });

    it("leaves the session lookup alone while sign-in is limited, so a signed-in page keeps working", async () => {
      const instance = await start(library(), LIMIT);
      const signedIn = await instance.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        remoteAddress: "10.0.0.8",
        headers: { origin: ORIGIN },
        payload: { email: USER.email, password: USER.password },
      });
      const cookie = [signedIn.headers["set-cookie"]]
        .flat()
        .map((c) => String(c).split(";")[0])
        .join("; ");
      for (let i = 0; i < 3; i++) await wrongPassword(instance, { remoteAddress: "10.0.0.8" });
      expect((await wrongPassword(instance, { remoteAddress: "10.0.0.8" })).statusCode).toBe(429);

      const session = await instance.inject({
        method: "GET",
        url: "/api/auth/get-session",
        remoteAddress: "10.0.0.8",
        headers: { cookie },
      });
      expect(session.statusCode).toBe(200);
    });
  });
});
