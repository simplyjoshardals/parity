import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MUTATIONS } from "../scripts/mutations.js";
import {
  EXPECTED_CHECKS,
  SUITE_DATABASE,
  judgeSuite,
  parseArgs,
  parseSuiteResult,
  withDatabase,
} from "../scripts/suite-helpers.js";

describe("withDatabase", () => {
  it("swaps only the database name", () => {
    expect(withDatabase("postgresql://u:p@127.0.0.1:5432/recon", "recon_suite")).toBe(
      "postgresql://u:p@127.0.0.1:5432/recon_suite",
    );
  });

  it("keeps a percent-encoded password and the query string", () => {
    expect(withDatabase("postgresql://u:p%23ss@127.0.0.1:5433/recon?sslmode=disable", "x")).toBe(
      "postgresql://u:p%23ss@127.0.0.1:5433/x?sslmode=disable",
    );
  });

  it("works with the postgres:// spelling", () => {
    expect(withDatabase("postgres://u:p@h/recon", "x")).toBe("postgres://u:p@h/x");
  });

  it("encodes an unusual database name instead of breaking the URL", () => {
    expect(withDatabase("postgresql://u:p@h/recon", "a/b")).toBe("postgresql://u:p@h/a%2Fb");
  });

  it("names the scratch database, never the dev one", () => {
    expect(SUITE_DATABASE).toBe("recon_suite");
  });
});

describe("parseSuiteResult", () => {
  it("reads the counts from the last RESULT line", () => {
    const output = "PASS  a\nFAIL  b\n\nRESULT: 83 passed, 1 failed\n";
    expect(parseSuiteResult(output)).toEqual({ passed: 83, failed: 1 });
  });

  it("uses the last RESULT line when there are several", () => {
    expect(parseSuiteResult("RESULT: 1 passed, 0 failed\nRESULT: 84 passed, 0 failed\n")).toEqual({
      passed: 84,
      failed: 0,
    });
  });

  it("returns undefined when there is no RESULT line", () => {
    expect(parseSuiteResult("psql: error: connection refused\n")).toBeUndefined();
    expect(parseSuiteResult("")).toBeUndefined();
  });

  it("ignores a RESULT-like phrase that is not a whole line", () => {
    expect(parseSuiteResult("the RESULT: 84 passed, 0 failed was faked")).toBeUndefined();
  });
});

describe("judgeSuite", () => {
  it(`accepts exactly ${EXPECTED_CHECKS} passes and no failures`, () => {
    expect(judgeSuite(`RESULT: ${EXPECTED_CHECKS} passed, 0 failed\n`)).toEqual({ ok: true });
  });

  it("rejects any failure", () => {
    const verdict = judgeSuite("RESULT: 83 passed, 1 failed\n");
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("1 check");
  });

  it("rejects a different number of checks, so a silently shrunk suite is noticed", () => {
    const verdict = judgeSuite("RESULT: 80 passed, 0 failed\n");
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain(String(EXPECTED_CHECKS));
  });

  it("rejects output with no RESULT line", () => {
    const verdict = judgeSuite("nothing useful\n");
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("RESULT");
  });
});

describe("parseArgs", () => {
  it("defaults to the whole run", () => {
    expect(parseArgs([])).toEqual({ kind: "all" });
  });

  it("ignores one leading -- that a package manager may add", () => {
    expect(parseArgs(["--", "--build-only"])).toEqual({ kind: "build-only" });
  });

  it.each([
    [["--build-only"], { kind: "build-only" }],
    [["--tests-only"], { kind: "tests-only" }],
    [["--mutate", "drop-check"], { kind: "mutate", name: "drop-check" }],
    [
      ["--prisma", "migrate", "diff", "--exit-code"],
      { kind: "prisma", args: ["migrate", "diff", "--exit-code"] },
    ],
  ])("understands %j", (argv, expected) => {
    expect(parseArgs(argv)).toEqual(expected);
  });

  it.each([
    ["an unknown flag", ["--bogus"]],
    ["two modes at once", ["--build-only", "--tests-only"]],
    ["--mutate without a name", ["--mutate"]],
    ["--mutate with a flag as its name", ["--mutate", "--build-only"]],
    ["--mutate with extra words", ["--mutate", "a", "b"]],
    ["--prisma without arguments", ["--prisma"]],
  ])("rejects %s", (_label, argv) => {
    expect(parseArgs(argv)).toBeUndefined();
  });
});

describe("mutations", () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const kitDir = path.join(repoRoot, "db-kit/migrations");
  const kitSql = readdirSync(kitDir)
    .filter((file) => /^\d{4}_.*\.sql$/.test(file))
    .map((file) => readFileSync(path.join(kitDir, file), "utf8"))
    .join("\n");

  it("has the planned set, each with a kebab-case name", () => {
    expect(Object.keys(MUTATIONS).sort()).toEqual([
      "add-column",
      "add-index",
      "disable-rls",
      "drop-check",
      "drop-generated-expression",
      "drop-partial-index",
      "drop-policy",
      "drop-trigger",
      "grant-extra",
      "revoke-grant",
    ]);
    for (const name of Object.keys(MUTATIONS)) expect(name).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });

  it.each(Object.entries(MUTATIONS))(
    "%s names an object that really exists in the kit SQL",
    (_name, mutation) => {
      expect(mutation.sql.trim().length).toBeGreaterThan(0);
      expect(mutation.description.length).toBeGreaterThan(0);
      expect(kitSql).toContain(mutation.probe);
    },
  );

  it("is a single statement each, so psql -c runs it atomically", () => {
    for (const mutation of Object.values(MUTATIONS)) expect(mutation.sql).not.toContain(";");
  });
});
