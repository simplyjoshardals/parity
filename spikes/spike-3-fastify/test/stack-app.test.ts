// Spike 3D (T0b.4): the checks on the stack app that need no database. With no cookie, Better Auth
// finds no session and never reads a row, so a stand-in Prisma client is enough. The signed-in side of
// the same routes is in stack-app.db.test.ts, and the whole thing behind Caddy is stack.stack.test.ts.
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { createAuth, SECRET_MIN_LENGTH } from "../src/auth.js";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { buildStackApp } from "../src/stack-app.js";

const ORIGIN = "http://localhost:8081";
const prisma = {} as PrismaClient;

describe("buildStackApp, anonymous callers", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function build(): Promise<FastifyInstance> {
    const auth = createAuth({ prisma, secret: "x".repeat(SECRET_MIN_LENGTH), baseURL: ORIGIN });
    app = await buildStackApp({ auth, publicOrigin: ORIGIN });
    return app;
  }

  it("answers /api/v1/me with a 401 of its own: JSON, a code, and no redirect", async () => {
    const response = await (await build()).inject({ method: "GET", url: "/api/v1/me" });
    expect(response.statusCode).toBe(401);
    expect(response.headers["content-type"]).toMatch(/^application\/json/);
    expect(response.headers["location"]).toBeUndefined();
    expect(response.json()).toEqual({ code: "UNAUTHENTICATED" });
  });

  it("refuses the observation route too: it is a route, so the same policy applies", async () => {
    const response = await (
      await build()
    ).inject({
      method: "GET",
      url: "/api/v1/spike/proxy-info",
      headers: { "x-forwarded-for": "198.51.100.7" },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ code: "UNAUTHENTICATED" });
    // Nothing about the caller leaks to someone who is not signed in.
    expect(response.body).not.toContain("198.51.100.7");
  });

  it("answers a cookie it cannot verify with the same 401, not a 500", async () => {
    const response = await (
      await build()
    ).inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: "better-auth.session_token=not-a-signed-value.AAAA" },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ code: "UNAUTHENTICATED" });
  });

  it("sends no CORS header: on one origin the API has no reason to", async () => {
    const response = await (
      await build()
    ).inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { origin: ORIGIN },
    });
    const names = Object.keys(response.headers).filter((name) =>
      name.startsWith("access-control-"),
    );
    expect(names).toEqual([]);
  });
});

describe("buildStackApp, 3F settings (T0b.6)", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function build(
    settings: Partial<Parameters<typeof buildStackApp>[0]>,
  ): Promise<FastifyInstance> {
    const auth = createAuth({ prisma, secret: "x".repeat(SECRET_MIN_LENGTH), baseURL: ORIGIN });
    app = await buildStackApp({ auth, publicOrigin: ORIGIN, ...settings });
    return app;
  }

  // An endpoint the library does not have: the limiter treats an unknown path as strict (3C), and the
  // library answers 404 without touching a database, which this file does not have. What is under test
  // is only whether the limiter counted the request, and for whom.
  async function attempt(instance: FastifyInstance, forwardedFor: string): Promise<number> {
    const response = await instance.inject({
      method: "POST",
      url: "/api/auth/not-an-endpoint",
      remoteAddress: "127.0.0.1",
      headers: { "x-forwarded-for": forwardedFor, origin: ORIGIN },
    });
    return response.statusCode;
  }

  it("has no limiter and no trusted proxy by default, so the 3D stack is unchanged", async () => {
    const instance = await build({});
    const statuses: number[] = [];
    for (let index = 0; index < 8; index += 1)
      statuses.push(await attempt(instance, "198.51.100.7"));
    expect(statuses).not.toContain(429);
    expect(statuses[0]).toBe(404);
  });

  it("counts each caller behind a named proxy separately when the limiter is on", async () => {
    const instance = await build({
      loginLimit: true,
      trustProxy: { kind: "addresses", addresses: ["127.0.0.1"] },
    });
    const statuses: number[] = [];
    for (let index = 0; index < 6; index += 1)
      statuses.push(await attempt(instance, "198.51.100.7"));
    expect(statuses.slice(0, 5)).not.toContain(429);
    expect(statuses[5]).toBe(429);
    // Another caller behind the same proxy still has its whole budget.
    expect(await attempt(instance, "198.51.100.8")).not.toBe(429);
  });

  it("without a named proxy, two callers behind it share one budget (what 3D saw)", async () => {
    const instance = await build({ loginLimit: true });
    for (let index = 0; index < 5; index += 1) await attempt(instance, "198.51.100.7");
    expect(await attempt(instance, "198.51.100.8")).toBe(429);
  });
});
