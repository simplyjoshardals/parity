// Spike 3C (scenario 3, rest): how `role` and `isActive` are stored and enforced, on a real Postgres
// (recon_spike3) built from the project's migrations, through the real Prisma 7 adapter.
// Skips itself unless SPIKE_3_DATABASE_URL is set; `pnpm --filter @parity/spike-3 test:db` runs it.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Role } from "../src/access.js";
import { createAuth, type Auth } from "../src/auth.js";
import { authPlugin } from "../src/auth-plugin.js";
import { createSpikePrismaClient, type PrismaClient } from "../src/db.js";
import { emptyAuthTables, readSpikeDatabaseUrl, rebuildAuthTables } from "./db-setup.js";
import { browserCookies, hasSessionCookie } from "./http-helpers.js";

const databaseUrl = readSpikeDatabaseUrl();
const ORIGIN = "http://localhost:4000";
const SECRET = "spike-3c-test-secret-0123456789-abcdef";
const USER = { name: "Ada Analyst", email: "ada@example.com", password: "correct horse battery" };

describe.skipIf(databaseUrl === undefined)("role and isActive (scenario 3, rest)", () => {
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
    // The limiter has its own tests; here it would only count the many sign-ins of one address.
    await app.register(authPlugin, { auth, baseURL: ORIGIN, rateLimit: false });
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
  const signUp = (extra: Record<string, unknown> = {}) =>
    post("/api/auth/sign-up/email", { ...USER, ...extra });
  const signIn = (password = USER.password, email = USER.email) =>
    post("/api/auth/sign-in/email", { email, password });
  const get = (url: string, cookie?: string) =>
    server().inject({ method: "GET", url, headers: cookie ? { cookie } : {} });
  const me = (cookie?: string) => get("/api/v1/me", cookie);
  const adminOnly = (cookie?: string) => get("/api/v1/spike/admin-only", cookie);

  async function signedIn(): Promise<string> {
    await signUp();
    return browserCookies(await signIn());
  }
  const setRole = (role: string) =>
    prisma.user.update({ where: { email: USER.email }, data: { role } });

  describe("storage", () => {
    it("gives a new user the role VIEWER and isActive true", async () => {
      const response = await signUp();
      expect(response.statusCode).toBe(200);
      const stored = await prisma.user.findUniqueOrThrow({ where: { email: USER.email } });
      expect(stored.role).toBe("VIEWER");
      expect(stored.isActive).toBe(true);
      expect(response.json<{ user: Record<string, unknown> }>().user).toMatchObject({
        role: "VIEWER",
        isActive: true,
      });
    });

    it("ignores role and isActive sent in the sign-up body", async () => {
      const response = await signUp({ role: "ADMIN", isActive: false });
      expect(response.statusCode).toBe(200);
      const stored = await prisma.user.findUniqueOrThrow({ where: { email: USER.email } });
      expect(stored.role).toBe("VIEWER");
      expect(stored.isActive).toBe(true);
    });

    it("refuses role and isActive in update-user (input: false), and changes nothing", async () => {
      const cookie = await signedIn();
      for (const field of [
        { role: "ADMIN" },
        { role: "VIEWER" },
        { isActive: true },
        { isActive: "no" },
      ]) {
        const response = await post("/api/auth/update-user", field, cookie);
        expect(response.statusCode, JSON.stringify(field)).toBe(400);
        expect(response.json()).toMatchObject({ code: "FIELD_NOT_ALLOWED" });
      }
      const stored = await prisma.user.findUniqueOrThrow({ where: { email: USER.email } });
      expect([stored.role, stored.isActive]).toEqual(["VIEWER", true]);
    });

    it("drops a falsy isActive silently instead of refusing it, and still never stores it (measured quirk)", async () => {
      const cookie = await signedIn();
      // Alone, the body has nothing left to update: 400 without the FIELD_NOT_ALLOWED code.
      const alone = await post("/api/auth/update-user", { isActive: false }, cookie);
      expect(alone.statusCode).toBe(400);
      expect(alone.json()).toEqual({ message: "No fields to update" });
      // Next to an allowed field, the allowed one is applied and the falsy one is ignored: 200.
      const next = await post(
        "/api/auth/update-user",
        { isActive: false, name: "Renamed" },
        cookie,
      );
      expect(next.statusCode).toBe(200);
      const stored = await prisma.user.findUniqueOrThrow({ where: { email: USER.email } });
      expect([stored.name, stored.role, stored.isActive]).toEqual(["Renamed", "VIEWER", true]);
    });

    it("the database refuses a role outside the three (migration 0003's CHECK)", async () => {
      await signUp();
      await expect(setRole("SUPERUSER")).rejects.toThrow(/user_role_valid/);
      await expect(setRole("admin")).rejects.toThrow(/user_role_valid/);
      await setRole("ANALYST");
      expect((await prisma.user.findUniqueOrThrow({ where: { email: USER.email } })).role).toBe(
        "ANALYST",
      );
    });

    it("returns role and isActive to the library's own get-session, which is why that route needs a decision in T1.1", async () => {
      const cookie = await signedIn();
      const body = (await get("/api/auth/get-session", cookie)).json<{
        user: Record<string, unknown>;
      }>();
      expect(body.user).toMatchObject({ role: "VIEWER", isActive: true });
    });
  });

  describe("enforcement of the role", () => {
    it("answers 401 with no cookie and names the role in /api/v1/me", async () => {
      expect((await me()).statusCode).toBe(401);
      expect((await adminOnly()).statusCode).toBe(401);

      const cookie = await signedIn();
      const response = await me(cookie);
      expect(response.statusCode).toBe(200);
      const body = response.json<Record<string, unknown>>();
      expect(Object.keys(body).sort()).toEqual(["email", "id", "name", "role"]);
      expect(body["role"]).toBe("VIEWER");
      for (const row of await prisma.session.findMany())
        expect(response.body).not.toContain(row.token);
    });

    it.each<[Role, number, unknown]>([
      ["VIEWER", 403, { code: "FORBIDDEN" }],
      ["ANALYST", 403, { code: "FORBIDDEN" }],
      ["ADMIN", 200, { ok: true, role: "ADMIN" }],
    ])("an %s on the admin-only route gets %s", async (role, status, body) => {
      const cookie = await signedIn();
      await setRole(role);
      const response = await adminOnly(cookie);
      expect(response.statusCode).toBe(status);
      expect(response.json()).toEqual(body);
    });

    it("sees a changed role on the very next request, with no new sign-in", async () => {
      const cookie = await signedIn();
      expect((await adminOnly(cookie)).statusCode).toBe(403);
      await setRole("ADMIN");
      expect((await adminOnly(cookie)).statusCode).toBe(200);
      await setRole("VIEWER");
      expect((await adminOnly(cookie)).statusCode).toBe(403);
    });
  });

  describe("enforcement of isActive", () => {
    const deactivate = () =>
      prisma.user.update({ where: { email: USER.email }, data: { isActive: false } });

    it("a cookie issued before the deactivation is refused on the next request with 403 ACCOUNT_DEACTIVATED", async () => {
      const cookie = await signedIn();
      expect((await me(cookie)).statusCode).toBe(200);
      await deactivate();

      expect((await me(cookie)).json()).toEqual({ code: "ACCOUNT_DEACTIVATED" });
      expect((await me(cookie)).statusCode).toBe(403);
      // Even an ADMIN's cookie: the check comes before the role.
      await setRole("ADMIN");
      expect((await adminOnly(cookie)).json()).toEqual({ code: "ACCOUNT_DEACTIVATED" });
    });

    it("sign-in with the right password is refused with 403, sets no cookie and creates no session", async () => {
      await signUp();
      await deactivate();
      const before = await prisma.session.count();

      const response = await signIn();
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({
        code: "ACCOUNT_DEACTIVATED",
        message: "This account has been turned off.",
      });
      expect(hasSessionCookie(response)).toBe(false);
      expect(await prisma.session.count()).toBe(before);
    });

    it("a wrong password or an unknown email still answers 401, so only someone who knows the password learns the account is off", async () => {
      await signUp();
      await deactivate();
      const wrong = await signIn("not the password");
      const unknown = await signIn(USER.password, "nobody@example.com");
      expect(wrong.statusCode).toBe(401);
      expect(unknown.statusCode).toBe(401);
      expect(wrong.json()).toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD" });
      expect(unknown.json()).toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD" });
    });

    it("deleting the user's session rows (what the API may do: DELETE on session) turns the old cookie into a 401", async () => {
      const cookie = await signedIn();
      await deactivate();
      await prisma.session.deleteMany({ where: { user: { email: USER.email } } });
      expect((await me(cookie)).statusCode).toBe(401);
    });

    it("turning the user back on restores sign-in", async () => {
      await signUp();
      await deactivate();
      expect((await signIn()).statusCode).toBe(403);
      await prisma.user.update({ where: { email: USER.email }, data: { isActive: true } });
      const response = await signIn();
      expect(response.statusCode).toBe(200);
      expect((await me(browserCookies(response))).statusCode).toBe(200);
    });
  });

  describe("sign-up switched off (disableSignUp)", () => {
    it("refuses sign-up and still lets an existing user sign in", async () => {
      await signUp();
      const closed = createAuth({ prisma, secret: SECRET, baseURL: ORIGIN, disableSignUp: true });
      const other = Fastify();
      await other.register(authPlugin, { auth: closed, baseURL: ORIGIN, rateLimit: false });
      try {
        const refused = await other.inject({
          method: "POST",
          url: "/api/auth/sign-up/email",
          headers: { origin: ORIGIN },
          payload: { name: "Eve", email: "eve@example.com", password: "another long password" },
        });
        expect(refused.statusCode).toBe(400);
        expect(await prisma.user.count({ where: { email: "eve@example.com" } })).toBe(0);

        const signedInResponse = await other.inject({
          method: "POST",
          url: "/api/auth/sign-in/email",
          headers: { origin: ORIGIN },
          payload: { email: USER.email, password: USER.password },
        });
        expect(signedInResponse.statusCode).toBe(200);
      } finally {
        await other.close();
      }
    });

    it("also blocks the server-side signUpEmail, so an admin creates users through the context's internal adapter, with a role", async () => {
      const closed = createAuth({ prisma, secret: SECRET, baseURL: ORIGIN, disableSignUp: true });
      await expect(
        closed.api.signUpEmail({
          body: { name: "Eve", email: "eve@example.com", password: "another long password" },
        }),
      ).rejects.toThrow(/not enabled/);

      // What T1.x's admin route will do: hash the password with the library's own hasher, create the
      // user with the role the admin chose, and link the credential account.
      const context = await closed.$context;
      // The second argument is required in 1.7 (the provisioning source); "admin" is a listed value.
      const created = await context.internalAdapter.createUser(
        { email: "ana@example.com", name: "Ana", emailVerified: false, role: "ANALYST" },
        { method: "admin" },
      );
      await context.internalAdapter.linkAccount({
        userId: created.id,
        providerId: "credential",
        accountId: created.id,
        password: await context.password.hash("a long admin chosen password"),
      });
      const stored = await prisma.user.findUniqueOrThrow({ where: { email: "ana@example.com" } });
      expect([stored.role, stored.isActive]).toEqual(["ANALYST", true]);

      const other = Fastify();
      await other.register(authPlugin, { auth: closed, baseURL: ORIGIN, rateLimit: false });
      try {
        const response = await other.inject({
          method: "POST",
          url: "/api/auth/sign-in/email",
          headers: { origin: ORIGIN },
          payload: { email: "ana@example.com", password: "a long admin chosen password" },
        });
        expect(response.statusCode).toBe(200);
        const mine = await other.inject({
          method: "GET",
          url: "/api/v1/me",
          headers: { cookie: browserCookies(response) },
        });
        expect(mine.json()).toMatchObject({ email: "ana@example.com", role: "ANALYST" });
      } finally {
        await other.close();
      }
    });
  });
});
