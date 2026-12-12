// Spike 3C (T0b.3): "whether the base path can move". The checks that need no database. The end-to-end
// proof (sign-in under /api/v1/auth, the old path gone) is in auth.basepath.db.test.ts.
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { DEFAULT_BASE_PATH, assertBasePath, createAuth, SECRET_MIN_LENGTH } from "../src/auth.js";
import { authPlugin } from "../src/auth-plugin.js";
import type { PrismaClient } from "../src/generated/prisma/client.js";

const SECRET = "x".repeat(SECRET_MIN_LENGTH);
const ORIGIN = "http://localhost:4000";
const prisma = {} as PrismaClient;

describe("assertBasePath", () => {
  it("accepts the contract's path and one under /api/v1", () => {
    for (const path of [DEFAULT_BASE_PATH, "/api/v1/auth", "/auth", "/a/b_c-d.e~f"]) {
      expect(() => assertBasePath(path), path).not.toThrow();
    }
  });

  it("refuses a path that cannot match a route", () => {
    for (const path of [
      "",
      "/",
      "api/auth",
      "/api/auth/",
      "/api//auth",
      "/api/auth?x=1",
      "/api/auth#a",
      "/api/ auth",
    ]) {
      expect(() => assertBasePath(path), JSON.stringify(path)).toThrow(/base path/);
    }
  });
});

describe("createAuth and the plugin agree on the path", () => {
  it("passes the path to Better Auth, and defaults to /api/auth", () => {
    expect(createAuth({ prisma, secret: SECRET, baseURL: ORIGIN }).options.basePath).toBe(
      DEFAULT_BASE_PATH,
    );
    expect(
      createAuth({ prisma, secret: SECRET, baseURL: ORIGIN, basePath: "/api/v1/auth" }).options
        .basePath,
    ).toBe("/api/v1/auth");
  });

  it("createAuth refuses a bad path before it builds anything", () => {
    expect(() =>
      createAuth({ prisma, secret: SECRET, baseURL: ORIGIN, basePath: "/api/auth/" }),
    ).toThrow(/base path/);
  });

  it("the plugin refuses to start when its path differs from Better Auth's", async () => {
    const auth = createAuth({ prisma, secret: SECRET, baseURL: ORIGIN, basePath: "/api/v1/auth" });
    const app = Fastify();
    // The default /api/auth against a Better Auth created for /api/v1/auth: a mismatch.
    await expect(app.register(authPlugin, { auth, baseURL: ORIGIN })).rejects.toThrow(/differs/);
    await app.close();
  });
});
