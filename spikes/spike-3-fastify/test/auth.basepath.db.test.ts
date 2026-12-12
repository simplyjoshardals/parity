// Spike 3C (T0b.3): "whether the base path can move", end to end on a real Postgres. Better Auth is
// created with basePath /api/v1/auth and the plugin mounts its catch-all there. The path-only checks
// (what assertBasePath accepts, the startup refusal on a mismatch) are in base-path.test.ts.
// Skips itself unless SPIKE_3_DATABASE_URL is set.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAuth, type Auth } from "../src/auth.js";
import { authPlugin } from "../src/auth-plugin.js";
import { createSpikePrismaClient, type PrismaClient } from "../src/db.js";
import { emptyAuthTables, readSpikeDatabaseUrl, rebuildAuthTables } from "./db-setup.js";
import { SESSION_COOKIE, browserCookies } from "./http-helpers.js";

const databaseUrl = readSpikeDatabaseUrl();
const ORIGIN = "http://localhost:4000";
const MOVED = "/api/v1/auth";
const USER = { name: "Ada Analyst", email: "ada@example.com", password: "correct horse battery" };

describe.skipIf(databaseUrl === undefined)("the base path moved to /api/v1/auth", () => {
  let prisma: PrismaClient;
  let auth: Auth;
  let app: FastifyInstance | undefined;

  beforeAll(async () => {
    prisma = createSpikePrismaClient(databaseUrl ?? "");
    await rebuildAuthTables(prisma);
    auth = createAuth({
      prisma,
      secret: "spike-3c-test-secret-0123456789-abcdef",
      baseURL: ORIGIN,
      basePath: MOVED,
    });
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await emptyAuthTables(prisma);
    app = Fastify();
    await app.register(authPlugin, { auth, baseURL: ORIGIN, basePath: MOVED, rateLimit: false });
  });
  afterEach(async () => {
    await app?.close();
  });

  function server(): FastifyInstance {
    if (!app) throw new Error("the app is built in beforeEach");
    return app;
  }
  const post = (url: string, payload: Record<string, unknown>, cookie?: string) =>
    server().inject({
      method: "POST",
      url,
      headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}) },
      payload,
    });

  it("signs up, signs in and reads the session under the new path, with the same cookie as before", async () => {
    expect((await post(`${MOVED}/sign-up/email`, USER)).statusCode).toBe(200);
    const response = await post(`${MOVED}/sign-in/email`, {
      email: USER.email,
      password: USER.password,
    });
    expect(response.statusCode).toBe(200);

    const cookie = response.cookies.find((c) => c.name === SESSION_COOKIE);
    // Path stays "/": the cookie is not tied to the auth prefix, so /api/v1/me still receives it.
    expect(cookie).toMatchObject({ path: "/", httpOnly: true, sameSite: "Lax" });

    const header = browserCookies(response);
    const me = await server().inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: header },
    });
    expect(me.statusCode).toBe(200);
    const session = await server().inject({
      method: "GET",
      url: `${MOVED}/get-session`,
      headers: { cookie: header },
    });
    expect(session.statusCode).toBe(200);
  });

  it("sign-out under the new path ends the session on the server", async () => {
    await post(`${MOVED}/sign-up/email`, USER);
    const cookie = browserCookies(
      await post(`${MOVED}/sign-in/email`, { email: USER.email, password: USER.password }),
    );
    expect((await post(`${MOVED}/sign-out`, {}, cookie)).statusCode).toBe(200);
    expect(
      (await server().inject({ method: "GET", url: "/api/v1/me", headers: { cookie } })).statusCode,
    ).toBe(401);
  });

  it("the old /api/auth path no longer exists: Fastify answers 404 and nothing reaches the library", async () => {
    const before = await prisma.user.count();
    const response = await post("/api/auth/sign-up/email", USER);
    expect(response.statusCode).toBe(404);
    expect(await prisma.user.count()).toBe(before);
  });

  it("a path that only starts like the prefix is not served by the library either", async () => {
    expect((await post("/api/v1/authx/sign-in/email", USER)).statusCode).toBe(404);
  });
});
