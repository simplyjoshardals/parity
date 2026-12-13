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
