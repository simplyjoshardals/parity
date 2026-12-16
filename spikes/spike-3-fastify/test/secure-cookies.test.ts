// Spike 3F (T0b.6, scenario 9): when is the session cookie `Secure`, and what is it called then?
// Measured with Better Auth's own in-memory adapter, so there is no database and no Docker. The cookie
// attributes depend on the base URL and the `advanced` options only, and those are what is built here
// (`advancedOptions` is the function `createAuth` uses). The same thing through a real TLS proxy, with
// `createAuth` itself, is proxy.stack.test.ts.
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { fromNodeHeaders } from "better-auth/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  advancedOptions,
  createAuth,
  SECRET_MIN_LENGTH,
  sessionCookieName,
  type CreateAuthOptions,
} from "../src/auth.js";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { parseSetCookie, type SetCookie } from "./cookie-jar.js";

const SECRET = "Zq8!vL2#mN5@xR7$tY1%wK4^bH6&cJ9*";

type Inputs = {
  readonly baseURL: string;
  readonly secureCookies?: boolean;
  /** Headers a proxy would add. They are sent to the library as they are. */
  readonly headers?: Readonly<Record<string, string>>;
};

function memoryAuth(inputs: Pick<CreateAuthOptions, "baseURL" | "secureCookies">) {
  const tables = { user: [], session: [], account: [], verification: [] };
  return betterAuth({
    secret: SECRET,
    baseURL: inputs.baseURL,
    basePath: "/api/auth",
    database: memoryAdapter(tables),
    emailAndPassword: { enabled: true },
    rateLimit: { enabled: false },
    advanced: advancedOptions(inputs),
  });
}

let counter = 0;

async function signUp(
  inputs: Inputs,
): Promise<{ cookie: SetCookie; auth: ReturnType<typeof memoryAuth> }> {
  const auth = memoryAuth(inputs);
  const origin = new URL(inputs.baseURL).origin;
  counter += 1;
  const response = await auth.handler(
    new Request(`${origin}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, ...inputs.headers },
      body: JSON.stringify({
        name: "Cookie Probe",
        email: `probe-${counter}@example.com`,
        password: "correct horse battery",
      }),
    }),
  );
  expect(response.status).toBe(200);
  const cookies = response.headers
    .getSetCookie()
    .map(parseSetCookie)
    .filter(
      (cookie): cookie is SetCookie => cookie !== null && cookie.name.endsWith("session_token"),
    );
  expect(cookies).toHaveLength(1);
  return { cookie: cookies[0] as SetCookie, auth };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the session cookie behind TLS (scenario 9)", () => {
  it("is Secure, HttpOnly, SameSite=Lax, host-only, and `__Secure-` prefixed when the base URL is https", async () => {
    const { cookie } = await signUp({ baseURL: "https://localhost:8443" });
    expect(cookie).toMatchObject({
      name: "__Secure-better-auth.session_token",
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      domain: null,
    });
    expect(cookie.maxAge ?? 0).toBeGreaterThan(0);
  });

  it("is not Secure on plain http, which is the development setup (3D)", async () => {
    const { cookie } = await signUp({ baseURL: "http://localhost:8081" });
    expect(cookie).toMatchObject({
      name: "better-auth.session_token",
      secure: false,
      httpOnly: true,
      sameSite: "Lax",
    });
  });

  it("MEASURED: X-Forwarded-Proto does not make it Secure. The base URL alone decides", async () => {
    // Behind TLS termination the API receives plain http from the proxy, with this header added. The
    // library does not read it, so a base URL that says http gives a cookie that is not Secure, in
    // production, with no error. That is why `secureCookies: true` exists.
    const { cookie } = await signUp({
      baseURL: "http://localhost:8081",
      headers: { "x-forwarded-proto": "https", "x-forwarded-host": "localhost:8443" },
    });
    expect(cookie.secure).toBe(false);
  });

  it("MEASURED: NODE_ENV=production does not make it Secure either", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { cookie } = await signUp({ baseURL: "http://localhost:8081" });
    expect(cookie.secure).toBe(false);
  });

  it("secureCookies: true makes it Secure whatever the base URL says, so a wrong URL cannot downgrade it", async () => {
    const { cookie } = await signUp({ baseURL: "http://localhost:8081", secureCookies: true });
    expect(cookie).toMatchObject({ name: "__Secure-better-auth.session_token", secure: true });
  });

  it("secureCookies: false removes Secure from an https origin. Never set it there", async () => {
    const { cookie } = await signUp({ baseURL: "https://localhost:8443", secureCookies: false });
    expect(cookie.secure).toBe(false);
  });
});

describe("sessionCookieName", () => {
  it.each([
    [{ baseURL: "https://localhost:8443" }, true],
    [{ baseURL: "http://localhost:8081" }, false],
    [{ baseURL: "http://localhost:8081", secureCookies: true }, true],
  ] as const)("names the cookie the library actually sends for %j", async (inputs, secure) => {
    const { cookie } = await signUp(inputs);
    expect(cookie.name).toBe(sessionCookieName(secure));
    expect(cookie.secure).toBe(secure);
  });
});

describe("a `__Secure-` cookie works for the session lookup", () => {
  it("is read back by getSession, which is what /api/v1/me does", async () => {
    const { cookie, auth } = await signUp({ baseURL: "https://localhost:8443" });
    const session = await auth.api.getSession({
      headers: fromNodeHeaders({ cookie: `${cookie.name}=${cookie.value}` }),
    });
    expect(session?.user.name).toBe("Cookie Probe");
  });

  it("is NOT read back under the unprefixed name: a client that guesses the name gets no session", async () => {
    const { cookie, auth } = await signUp({ baseURL: "https://localhost:8443" });
    const session = await auth.api.getSession({
      headers: fromNodeHeaders({ cookie: `better-auth.session_token=${cookie.value}` }),
    });
    expect(session).toBeNull();
  });
});

describe("createAuth passes the option on", () => {
  const prisma = {} as PrismaClient;
  const base = { prisma, secret: "x".repeat(SECRET_MIN_LENGTH), baseURL: "https://localhost:8443" };

  it("sets useSecureCookies only when asked", () => {
    expect(createAuth(base).options.advanced?.useSecureCookies).toBeUndefined();
    expect(createAuth({ ...base, secureCookies: true }).options.advanced?.useSecureCookies).toBe(
      true,
    );
    expect(createAuth({ ...base, secureCookies: false }).options.advanced?.useSecureCookies).toBe(
      false,
    );
  });
});
