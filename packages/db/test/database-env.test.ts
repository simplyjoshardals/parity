import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  classifyDatabaseError,
  describeDatabaseEnvError,
  parseDatabaseEnv,
  redactSecrets,
  redactUrl,
} from "../src/database-env.js";

const API = "postgresql://recon_api_login:s3cret-api@127.0.0.1:5432/recon";
const OWNER = "postgresql://recon_owner_login:s3cret-owner@127.0.0.1:5432/recon";

const parse = (databaseUrl: string | undefined, migrationUrl: string | undefined) =>
  parseDatabaseEnv({ DATABASE_URL: databaseUrl, MIGRATION_DATABASE_URL: migrationUrl });

describe("parseDatabaseEnv: accepts good input", () => {
  it("returns both URLs, trimmed", () => {
    expect(parse(`  ${API}  `, OWNER)).toEqual({
      ok: true,
      value: { runtimeUrl: API, migrationUrl: OWNER },
    });
  });

  it("accepts the postgres:// spelling", () => {
    const result = parse(API.replace("postgresql:", "postgres:"), OWNER);
    expect(result.ok).toBe(true);
  });

  it("accepts a percent-encoded password", () => {
    const result = parse("postgresql://recon_api_login:p%23ss%40word@127.0.0.1:5432/recon", OWNER);
    expect(result.ok).toBe(true);
  });
});

describe("parseDatabaseEnv: rejects bad input with errors the caller can tell apart", () => {
  it("reports both variables when neither is set", () => {
    const result = parseDatabaseEnv({});
    expect(result).toEqual({
      ok: false,
      errors: [
        { kind: "missing", variable: "DATABASE_URL" },
        { kind: "missing", variable: "MIGRATION_DATABASE_URL" },
      ],
    });
  });

  it.each([
    ["an empty string", ""],
    ["only whitespace", "   "],
  ])("treats %s as missing", (_label, value) => {
    const result = parse(value, OWNER);
    expect(result).toEqual({ ok: false, errors: [{ kind: "missing", variable: "DATABASE_URL" }] });
  });

  it.each([
    ["not a URL at all", "not a url", "not a valid URL"],
    ["a non-postgres scheme", "mysql://u:p@127.0.0.1:3306/recon", "postgresql://"],
    ["no user name", "postgresql://127.0.0.1:5432/recon", "user name"],
    ["no database name", "postgresql://u:p@127.0.0.1:5432", "database"],
    ["a bare slash as the database", "postgresql://u:p@127.0.0.1:5432/", "database"],
  ])("rejects %s", (_label, value, reasonPart) => {
    const result = parse(value, OWNER);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toHaveLength(1);
    const [error] = result.errors;
    expect(error?.kind).toBe("invalid_url");
    if (error?.kind === "invalid_url") {
      expect(error.variable).toBe("DATABASE_URL");
      expect(error.reason).toContain(reasonPart);
    }
  });

  it("reports an invalid migration URL against the right variable", () => {
    const result = parse(API, "nope");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toEqual([
      { kind: "invalid_url", variable: "MIGRATION_DATABASE_URL", reason: expect.any(String) },
    ]);
  });

  it("refuses to run the app as the migration user (same login in both URLs)", () => {
    const result = parse(API, API.replace("s3cret-api", "other-password"));
    expect(result).toEqual({
      ok: false,
      errors: [{ kind: "same_role", username: "recon_api_login" }],
    });
  });

  it("sees through percent-encoding when comparing logins", () => {
    const result = parse(API, OWNER.replace("recon_owner_login", "recon%5Fapi%5Flogin"));
    expect(result).toEqual({
      ok: false,
      errors: [{ kind: "same_role", username: "recon_api_login" }],
    });
  });

  it("does not also report same_role when one URL is already invalid", () => {
    const result = parse("nope", "nope");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.kind)).toEqual(["invalid_url", "invalid_url"]);
  });
});

describe("secrets never appear in output", () => {
  it("keeps passwords out of the parse errors and their descriptions", () => {
    const result = parse(
      API.replace("postgresql:", "mysql:"),
      API.replace("s3cret-api", "s3cret-two"),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const text =
      JSON.stringify(result.errors) + result.errors.map(describeDatabaseEnvError).join(" ");
    expect(text).not.toContain("s3cret");
  });

  it("describes each error kind with the variable to fix", () => {
    expect(describeDatabaseEnvError({ kind: "missing", variable: "DATABASE_URL" })).toContain(
      "DATABASE_URL",
    );
    expect(
      describeDatabaseEnvError({
        kind: "invalid_url",
        variable: "MIGRATION_DATABASE_URL",
        reason: "x",
      }),
    ).toContain("MIGRATION_DATABASE_URL");
    expect(describeDatabaseEnvError({ kind: "same_role", username: "recon_api_login" })).toContain(
      "recon_api_login",
    );
  });

  it("redactUrl keeps only user, host, port and database", () => {
    expect(redactUrl(`${API}?sslmode=require`)).toBe("recon_api_login@127.0.0.1:5432/recon");
  });

  it("redactUrl does not throw on garbage", () => {
    expect(redactUrl("garbage")).toBe("(invalid URL)");
  });

  it("redactSecrets masks a password inside free text", () => {
    const text = `could not connect to ${API} (and also postgres://x:hunter2@h/db)`;
    const cleaned = redactSecrets(text);
    expect(cleaned).not.toContain("s3cret-api");
    expect(cleaned).not.toContain("hunter2");
    expect(cleaned).toContain("recon_api_login:***@127.0.0.1");
  });
});

// Shapes below were captured from Prisma 7.10.1 with @prisma/adapter-pg (see ADR 0003).
const prismaError = (cause: Record<string, unknown>) => ({
  code: "P2010",
  meta: { driverAdapterError: { name: "DriverAdapterError", cause } },
  message: "Raw query failed.",
});

describe("classifyDatabaseError", () => {
  it.each([
    [
      "wrong password (28P01 inside P2010)",
      prismaError({ originalCode: "28P01", originalMessage: "password authentication failed" }),
      "bad_credentials",
    ],
    [
      "server not reachable (kind inside P2010)",
      prismaError({ kind: "DatabaseNotReachable", host: "127.0.0.1", port: 5455 }),
      "unreachable",
    ],
    [
      "database does not exist (kind inside P2010)",
      prismaError({ kind: "DatabaseDoesNotExist", originalCode: "3D000" }),
      "database_missing",
    ],
    [
      "database does not exist (3D000 only)",
      prismaError({ originalCode: "3D000" }),
      "database_missing",
    ],
    ["a raw pg auth error", { code: "28P01" }, "bad_credentials"],
    ["a raw pg invalid-authorization error", { code: "28000" }, "bad_credentials"],
    ["ECONNREFUSED", { code: "ECONNREFUSED" }, "unreachable"],
    ["ENOTFOUND", { code: "ENOTFOUND" }, "unreachable"],
    ["ETIMEDOUT", { code: "ETIMEDOUT" }, "unreachable"],
    ["Prisma P1000", { code: "P1000" }, "bad_credentials"],
    ["Prisma P1001", { code: "P1001" }, "unreachable"],
    ["Prisma P1003", { code: "P1003" }, "database_missing"],
    [
      "permission denied (42501 inside P2010)",
      prismaError({
        originalCode: "42501",
        originalMessage: 'permission denied to set role "recon_owner"',
      }),
      "permission_denied",
    ],
    ["a raw pg permission error", { code: "42501" }, "permission_denied"],
  ])("recognises %s", (_label, error, kind) => {
    expect(classifyDatabaseError(error).kind).toBe(kind);
  });

  it("quotes Postgres' own words for a permission error, on one line", () => {
    const failure = classifyDatabaseError(
      prismaError({
        originalCode: "42501",
        originalMessage: 'permission denied to set role "recon_owner"',
      }),
    );
    expect(failure.message).toBe('Permission denied: permission denied to set role "recon_owner".');
  });

  it("collapses a multi-line Prisma message to one line", () => {
    const failure = classifyDatabaseError(
      new Error("\nInvalid `prisma.$queryRaw()` invocation:\n\n\nsomething odd"),
    );
    expect(failure).toEqual({
      kind: "unknown",
      message: "Invalid `prisma.$queryRaw()` invocation: something odd",
    });
  });

  it("prefers Postgres' message over the Prisma wrapper for an unclassified code", () => {
    const failure = classifyDatabaseError(
      prismaError({ originalCode: "XX000", originalMessage: "internal error" }),
    );
    expect(failure).toEqual({ kind: "unknown", message: "internal error" });
  });

  it("falls back to unknown and keeps the message for a plain Error", () => {
    expect(classifyDatabaseError(new Error("boom"))).toEqual({
      kind: "unknown",
      message: "boom",
    });
  });

  it.each([
    ["a string", "just text"],
    ["null", null],
    ["undefined", undefined],
    ["an unrelated object", { code: 42 }],
  ])("never throws on %s", (_label, value) => {
    expect(classifyDatabaseError(value).kind).toBe("unknown");
  });

  it("redacts passwords in the message of an unknown error", () => {
    const failure = classifyDatabaseError(new Error(`failed for ${API}`));
    expect(failure.kind).toBe("unknown");
    expect(failure.message).not.toContain("s3cret-api");
  });
});

describe("the example configuration is itself valid", () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const read = (relative: string): string =>
    readFileSync(path.join(repoRoot, relative), "utf8").replace(/\r\n/g, "\n");

  const variables = Object.fromEntries(
    read(".env.example")
      .split("\n")
      .filter((line) => /^[A-Z_]+=/.test(line))
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      }),
  );

  it("passes parseDatabaseEnv", () => {
    expect(parseDatabaseEnv(variables).ok).toBe(true);
  });

  it("uses the dev logins from ADR 0002 and the loopback address", () => {
    const runtime = new URL(variables["DATABASE_URL"] ?? "");
    const migration = new URL(variables["MIGRATION_DATABASE_URL"] ?? "");
    expect(runtime.username).toBe("recon_api_login");
    expect(migration.username).toBe("recon_owner_login");
    expect(runtime.hostname).toBe("127.0.0.1");
    expect(migration.hostname).toBe("127.0.0.1");
  });

  it("keeps each URL password equal to its RECON_*_PASSWORD placeholder", () => {
    expect(new URL(variables["DATABASE_URL"] ?? "").password).toBe(variables["RECON_API_PASSWORD"]);
    expect(new URL(variables["MIGRATION_DATABASE_URL"] ?? "").password).toBe(
      variables["RECON_OWNER_PASSWORD"],
    );
  });

  it("keeps the generated Prisma client out of git", () => {
    expect(read(".gitignore")).toMatch(/^packages\/db\/src\/generated\/$/m);
  });
});
