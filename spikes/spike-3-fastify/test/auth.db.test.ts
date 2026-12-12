// Spike 3B (scenario 3, core), on a real Postgres (recon_spike3) through the real Prisma 7 adapter.
// Skips itself unless SPIKE_3_DATABASE_URL is set; `pnpm --filter @parity/spike-3 test:db` runs it.
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAuth, type Auth } from "../src/auth.js";
import { authPlugin } from "../src/auth-plugin.js";
import { createSpikePrismaClient, type PrismaClient } from "../src/db.js";
import { emptyAuthTables, readSpikeDatabaseUrl, rebuildAuthTables } from "./db-setup.js";

const databaseUrl = readSpikeDatabaseUrl();
const ORIGIN = "http://localhost:4000";
const SECRET = "spike-3b-test-secret-0123456789-abcdef";
const SESSION_COOKIE = "better-auth.session_token";
const USER = { name: "Ada Analyst", email: "ada@example.com", password: "correct horse battery" };

describe.skipIf(databaseUrl === undefined)("Better Auth in Fastify (scenario 3, core)", () => {
  let prisma: PrismaClient;
  let auth: Auth;
  let app: FastifyInstance | undefined;

  beforeAll(async () => {
    prisma = createSpikePrismaClient(databaseUrl ?? "");
    await rebuildAuthTables(prisma);
    auth = createAuth({ prisma, secret: SECRET, baseURL: ORIGIN });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await emptyAuthTables(prisma);
    app = Fastify();
    await app.register(authPlugin, { auth, baseURL: ORIGIN });
  });

  afterEach(async () => {
    await app?.close();
  });

  function server(): FastifyInstance {
    if (!app) throw new Error("the app is built in beforeEach");
    return app;
  }

  const post = (url: string, payload: Record<string, string>, cookie?: string) =>
    server().inject({
      method: "POST",
      url,
      // A browser on the single origin sends Origin on a POST. (Better Auth did not reject a foreign
      // Origin in any variant measured: RESULT.md, "Not proven", so no test here relies on it.)
      headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}) },
      payload,
    });

  const signUp = () => post("/api/auth/sign-up/email", USER);
  const signIn = (password = USER.password) =>
    post("/api/auth/sign-in/email", { email: USER.email, password });
  const me = (cookie?: string) =>
    server().inject({ method: "GET", url: "/api/v1/me", headers: cookie ? { cookie } : {} });

  /**
   * What a browser sends back after this response: EVERY cookie it was given, as one Cookie header,
   * minus the ones the response cleared. Sending only the session cookie would hide a cache cookie
   * (see the mutation note in RESULT.md, finding 3).
   */
  function browserCookies(response: LightMyRequestResponse): string {
    const raw = [response.headers["set-cookie"]]
      .flat()
      .filter((v): v is string => typeof v === "string");
    const pairs = raw.map((c) => c.split(";")[0] ?? "").filter((pair) => !pair.endsWith("="));
    if (!pairs.some((pair) => pair.startsWith(`${SESSION_COOKIE}=`))) {
      throw new Error(`no ${SESSION_COOKIE} in: ${JSON.stringify(raw)}`);
    }
    return pairs.join("; ");
  }

  /** Changes the last character of the session cookie's value, which breaks its signature. */
  function tamper(cookieHeader: string): string {
    return cookieHeader.replace(
      new RegExp(`(${SESSION_COOKIE}=[^;]*?)(.)(;|$)`),
      (_all, head: string, last: string, end: string) => `${head}${last === "A" ? "B" : "A"}${end}`,
    );
  }

  it("answers 401 on the protected route with no cookie", async () => {
    const response = await me();
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ code: "UNAUTHENTICATED" });
  });

  it("signs up, and the account is stored with a hashed password", async () => {
    const response = await signUp();
    expect(response.statusCode).toBe(200);

    const user = await prisma.user.findUniqueOrThrow({ where: { email: USER.email } });
    expect(user.name).toBe(USER.name);
    const account = await prisma.account.findFirstOrThrow({ where: { userId: user.id } });
    expect(account.providerId).toBe("credential");
    expect(account.password).toBeTruthy();
    expect(account.password).not.toBe(USER.password);
    expect(account.password).not.toContain(USER.password);
  });

  it("signs in through the catch-all and sets an HttpOnly, SameSite=Lax session cookie", async () => {
    await signUp();
    const response = await signIn();
    expect(response.statusCode).toBe(200);

    const cookie = response.cookies.find((c) => c.name === SESSION_COOKIE);
    expect(cookie).toBeDefined();
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe("Lax");
    expect(cookie?.path).toBe("/");
    // On http the cookie is not Secure. Behind TLS it must be: that is T0b.6 (scenario 9).
    expect(cookie?.secure).toBeFalsy();
    // The cookie value is signed, not the bare token and not readable JSON.
    expect(cookie?.value).toContain(".");

    expect(await prisma.session.count()).toBe(2); // the sign-up session and this one
  });

  it("returns the user from /api/v1/me with the cookie, and never the token or a hash", async () => {
    await signUp();
    const cookie = browserCookies(await signIn());

    const response = await me(cookie);
    expect(response.statusCode).toBe(200);
    const body = response.json<Record<string, unknown>>();
    // 3C added the role: it is what the page needs to hide buttons. Still no token, no hash.
    expect(Object.keys(body).sort()).toEqual(["email", "id", "name", "role"]);
    expect(body["email"]).toBe(USER.email);
    expect(body["name"]).toBe(USER.name);

    const stored = await prisma.session.findMany();
    for (const row of stored) expect(response.body).not.toContain(row.token);
    expect(response.body).not.toContain("password");
  });

  it("rejects a wrong password with 401 and sets no cookie", async () => {
    await signUp();
    const response = await signIn("not the password");
    expect(response.statusCode).toBe(401);
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(response.json<{ code: string }>().code).toBe("INVALID_EMAIL_OR_PASSWORD");
  });

  it("rejects an unknown email the same way as a wrong password", async () => {
    await signUp();
    const unknown = await post("/api/auth/sign-in/email", {
      email: "nobody@example.com",
      password: USER.password,
    });
    const wrong = await signIn("not the password");
    expect(unknown.statusCode).toBe(wrong.statusCode);
    expect(unknown.json<{ code: string }>().code).toBe(wrong.json<{ code: string }>().code);
  });

  it("rejects a tampered cookie", async () => {
    await signUp();
    const cookie = browserCookies(await signIn());
    const tampered = tamper(cookie);
    expect(tampered).not.toBe(cookie);
    expect((await me(tampered)).statusCode).toBe(401);
    // A cookie holding a real token but not signed with our secret is refused too.
    const row = await prisma.session.findFirstOrThrow();
    expect((await me(`${SESSION_COOKIE}=${row.token}`)).statusCode).toBe(401);
  });

  it("rejects a session whose row has expired", async () => {
    await signUp();
    const cookie = browserCookies(await signIn());
    expect((await me(cookie)).statusCode).toBe(200);

    await prisma.session.updateMany({ data: { expiresAt: new Date(Date.now() - 60_000) } });
    expect((await me(cookie)).statusCode).toBe(401);
  });

  it("logout invalidates the session on the server, not just in the browser", async () => {
    await signUp();
    const cookie = browserCookies(await signIn());
    expect((await me(cookie)).statusCode).toBe(200);
    const before = await prisma.session.count();

    const out = await post("/api/auth/sign-out", {}, cookie);
    expect(out.statusCode).toBe(200);
    // The response also tells the browser to drop the cookie ...
    expect(out.cookies.find((c) => c.name === SESSION_COOKIE)?.value).toBe("");

    // ... but the proof is the replay: the OLD cookie, sent again, no longer works, and its row is gone.
    expect(await prisma.session.count()).toBe(before - 1);
    const replay = await me(cookie);
    expect(replay.statusCode).toBe(401);
    expect(replay.json()).toEqual({ code: "UNAUTHENTICATED" });
  });

  it("logout ends only that session; another sign-in of the same user stays valid", async () => {
    await signUp();
    const first = browserCookies(await signIn());
    const second = browserCookies(await signIn());
    await post("/api/auth/sign-out", {}, first);
    expect((await me(first)).statusCode).toBe(401);
    expect((await me(second)).statusCode).toBe(200);
  });
});
