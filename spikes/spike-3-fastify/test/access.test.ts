// Spike 3C (T0b.3): the role and isActive check, with no database and no server.
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_DEACTIVATED,
  FORBIDDEN,
  ROLES,
  UNAUTHENTICATED,
  authorize,
  hasAtLeast,
  parseRole,
  type Role,
} from "../src/access.js";

const session = (user: { role?: unknown; isActive?: unknown }) => ({
  user: { id: "u1", name: "Ada", email: "ada@example.com", ...user },
});

describe("parseRole", () => {
  it("accepts exactly the three roles of migration 0003", () => {
    expect(ROLES).toEqual(["VIEWER", "ANALYST", "ADMIN"]);
    for (const role of ROLES) expect(parseRole(role)).toBe(role);
  });

  it("refuses anything else, including near misses", () => {
    for (const value of [
      "admin",
      "Admin",
      " ADMIN",
      "ADMIN ",
      "SUPERUSER",
      "",
      null,
      undefined,
      1,
      {},
    ]) {
      expect(parseRole(value), String(value)).toBeUndefined();
    }
  });
});

describe("hasAtLeast (a role includes the roles below it, BACKEND_CONTRACT.md 3)", () => {
  it.each<[Role, Role, boolean]>([
    ["VIEWER", "VIEWER", true],
    ["VIEWER", "ANALYST", false],
    ["VIEWER", "ADMIN", false],
    ["ANALYST", "VIEWER", true],
    ["ANALYST", "ANALYST", true],
    ["ANALYST", "ADMIN", false],
    ["ADMIN", "VIEWER", true],
    ["ADMIN", "ANALYST", true],
    ["ADMIN", "ADMIN", true],
  ])("%s against a minimum of %s is %s", (role, minimum, expected) => {
    expect(hasAtLeast(role, minimum)).toBe(expected);
  });
});

describe("authorize", () => {
  it("answers 401 UNAUTHENTICATED with no session", () => {
    expect(authorize(null)).toEqual({ ok: false, status: 401, code: UNAUTHENTICATED });
    expect(authorize(undefined, "ADMIN")).toEqual({
      ok: false,
      status: 401,
      code: UNAUTHENTICATED,
    });
  });

  it("lets any active user with a valid role through when no minimum is asked", () => {
    for (const role of ROLES) {
      const result = authorize(session({ role, isActive: true }));
      expect(result).toEqual({
        ok: true,
        actor: { id: "u1", name: "Ada", email: "ada@example.com", role },
      });
    }
  });

  it("answers 403 FORBIDDEN when the role is below the minimum", () => {
    expect(authorize(session({ role: "VIEWER", isActive: true }), "ANALYST")).toEqual({
      ok: false,
      status: 403,
      code: FORBIDDEN,
    });
    expect(authorize(session({ role: "ANALYST", isActive: true }), "ADMIN")).toEqual({
      ok: false,
      status: 403,
      code: FORBIDDEN,
    });
    expect(authorize(session({ role: "ADMIN", isActive: true }), "ADMIN").ok).toBe(true);
  });

  it("answers 403 ACCOUNT_DEACTIVATED for an inactive user, whatever the role", () => {
    for (const role of ROLES) {
      expect(authorize(session({ role, isActive: false }), "VIEWER")).toEqual({
        ok: false,
        status: 403,
        code: ACCOUNT_DEACTIVATED,
      });
    }
  });

  it("fails closed when isActive is missing or is not the boolean true", () => {
    for (const isActive of [undefined, null, "true", 1, 0, "", {}]) {
      const result = authorize(session({ role: "ADMIN", isActive }));
      expect(result, String(isActive)).toEqual({
        ok: false,
        status: 403,
        code: ACCOUNT_DEACTIVATED,
      });
    }
  });

  it("fails closed when the role is not one of the three", () => {
    for (const role of [undefined, null, "admin", "SUPERUSER", 7]) {
      const result = authorize(session({ role, isActive: true }));
      expect(result, String(role)).toEqual({ ok: false, status: 403, code: FORBIDDEN });
    }
  });

  it("checks isActive before the role, so a deactivated user never learns which role was missing", () => {
    expect(authorize(session({ role: "VIEWER", isActive: false }), "ADMIN")).toEqual({
      ok: false,
      status: 403,
      code: ACCOUNT_DEACTIVATED,
    });
  });

  it("copies only id, name, email and role into the actor", () => {
    const result = authorize({
      user: {
        id: "u1",
        name: "Ada",
        email: "a@x.com",
        role: "VIEWER",
        isActive: true,
        token: "secret",
      } as never,
    });
    expect(result.ok && Object.keys(result.actor).sort()).toEqual(["email", "id", "name", "role"]);
  });
});
