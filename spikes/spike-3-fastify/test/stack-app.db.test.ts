// Spike 3D (T0b.4), on a real Postgres (recon_spike3): the signed-in side of the stack app.
// Skips itself unless SPIKE_3_DATABASE_URL is set; `pnpm --filter @parity/spike-3 test:db` runs it.
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAuth, type Auth } from "../src/auth.js";
import { createSpikePrismaClient, type PrismaClient } from "../src/db.js";
import { buildStackApp } from "../src/stack-app.js";
import { emptyAuthTables, readSpikeDatabaseUrl, rebuildAuthTables } from "./db-setup.js";
import { browserCookies } from "./http-helpers.js";

const databaseUrl = readSpikeDatabaseUrl();
const ORIGIN = "http://localhost:8081";
const SECRET = "spike-3d-test-secret-0123456789-abcdef";
const USER = { name: "Ada Analyst", email: "ada@example.com", password: "correct horse battery" };

describe.skipIf(databaseUrl === undefined)("the stack app, signed in (scenarios 4 and 5)", () => {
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
    app = await buildStackApp({ auth, publicOrigin: ORIGIN });
  });

  afterEach(async () => {
    await app?.close();
  });

  function server(): FastifyInstance {
    if (!app) throw new Error("the app is built in beforeEach");
    return app;
  }

  async function signUp(): Promise<LightMyRequestResponse> {
    return server().inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: USER,
    });
  }

  it("does not rate-limit sign-in: behind Caddy every caller shares one address until T0b.6", async () => {
    // More strict-bucket calls than 3C's placeholder allows a minute (5). All of them are answered by the
    // library (401, wrong password), none by the limiter (429).
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const response = await server().inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: { origin: ORIGIN },
        payload: { email: USER.email, password: "wrong password" },
      });
      statuses.push(response.statusCode);
    }
    expect(statuses.every((status) => status === 401)).toBe(true);
  });

  it("answers the observation route for a signed-in caller, with named fields only", async () => {
    const cookie = browserCookies(await signUp());
    const response = await server().inject({
      method: "GET",
      url: "/api/v1/spike/proxy-info",
      headers: { cookie, host: "localhost:8081" },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<Record<string, unknown>>();
    expect(Object.keys(body).sort()).toEqual([
      "forwardedFor",
      "forwardedHost",
      "forwardedProto",
      "host",
      "ip",
      "peer",
      "trustProxy",
    ]);
    expect(body["host"]).toBe("localhost:8081");
    expect(body["forwardedFor"]).toBeNull();
    // The cookie header is never echoed, in any field.
    const sessionValue = (cookie.split("; ")[0] ?? "").replace(/^[^=]*=/, "");
    expect(sessionValue.length).toBeGreaterThan(20);
    expect(response.body).not.toContain(sessionValue);
  });

  it("keeps request.ip as the connecting address and does not take it from X-Forwarded-For", async () => {
    const cookie = browserCookies(await signUp());
    const response = await server().inject({
      method: "GET",
      url: "/api/v1/spike/proxy-info",
      remoteAddress: "172.18.0.1",
      headers: {
        cookie,
        "x-forwarded-for": "198.51.100.7",
        "x-forwarded-proto": "https",
        "x-forwarded-host": "parity.example",
      },
    });
    expect(response.json()).toMatchObject({
      ip: "172.18.0.1",
      peer: "172.18.0.1",
      trustProxy: "off",
      forwardedFor: "198.51.100.7",
      forwardedProto: "https",
      forwardedHost: "parity.example",
    });
  });

  it("answers /api/v1/me with the user and role, and no token, after sign-up", async () => {
    const cookie = browserCookies(await signUp());
    const response = await server().inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      id: expect.any(String),
      name: USER.name,
      email: USER.email,
      role: "VIEWER",
    });
  });
});
