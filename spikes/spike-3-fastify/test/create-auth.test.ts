import { describe, expect, it } from "vitest";
import { assertAuthOptions, createAuth, SECRET_MIN_LENGTH } from "../src/auth.js";
import type { PrismaClient } from "../src/generated/prisma/client.js";

const SECRET = "x".repeat(SECRET_MIN_LENGTH);
const ORIGIN = "http://localhost:4000";

describe("assertAuthOptions (fails closed at startup)", () => {
  it("accepts a long enough secret and an origin", () => {
    expect(() => assertAuthOptions({ secret: SECRET, baseURL: ORIGIN })).not.toThrow();
    expect(() => assertAuthOptions({ secret: SECRET, baseURL: `${ORIGIN}/` })).not.toThrow();
    expect(() =>
      assertAuthOptions({ secret: SECRET, baseURL: "https://parity.example" }),
    ).not.toThrow();
  });

  it("refuses a short or empty secret without printing it", () => {
    for (const secret of ["", "short-secret-value", "y".repeat(SECRET_MIN_LENGTH - 1)]) {
      let message = "";
      try {
        assertAuthOptions({ secret, baseURL: ORIGIN });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain(`at least ${SECRET_MIN_LENGTH}`);
      if (secret) expect(message).not.toContain(secret);
    }
  });

  it("refuses a base URL that is not an http(s) origin", () => {
    for (const baseURL of [
      "",
      "localhost:4000",
      "ftp://localhost",
      `${ORIGIN}/api/auth`,
      `${ORIGIN}/?x=1`,
      `${ORIGIN}/#top`,
    ]) {
      expect(() => assertAuthOptions({ secret: SECRET, baseURL }), baseURL).toThrow();
    }
  });

  it("createAuth applies the same checks before it builds anything", () => {
    const prisma = {} as PrismaClient;
    expect(() => createAuth({ prisma, secret: "short", baseURL: ORIGIN })).toThrow(/at least/);
    expect(() => createAuth({ prisma, secret: SECRET, baseURL: "nope" })).toThrow(/valid URL/);
  });
});
