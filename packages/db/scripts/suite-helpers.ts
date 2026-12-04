// Pure helpers for run-suite.ts. No I/O, so they are unit-tested without Docker or a database.

/** The scratch database the db-kit suite runs in. It is dropped and recreated on every run. */
export const SUITE_DATABASE = "recon_suite";

/** How many checks db-kit has (DATA_MODEL.md 9.1). Update it deliberately when checks are added. */
export const EXPECTED_CHECKS = 84;

/** The same connection URL pointed at another database: user, password, host, port and query stay. */
export function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${encodeURIComponent(database)}`;
  return parsed.toString();
}

export type Command =
  | { readonly kind: "all" }
  | { readonly kind: "build-only" }
  | { readonly kind: "tests-only" }
  | { readonly kind: "mutate"; readonly name: string }
  | { readonly kind: "prisma"; readonly args: readonly string[] };

/** Reads the command line of run-suite.ts. Returns undefined for anything it does not understand. */
export function parseArgs(argv: readonly string[]): Command | undefined {
  const args = argv[0] === "--" ? argv.slice(1) : argv;
  const [first, ...rest] = args;
  if (first === undefined) return { kind: "all" };
  if (first === "--build-only" && rest.length === 0) return { kind: "build-only" };
  if (first === "--tests-only" && rest.length === 0) return { kind: "tests-only" };
  if (first === "--mutate" && rest.length === 1 && rest[0] && !rest[0].startsWith("--")) {
    return { kind: "mutate", name: rest[0] };
  }
  if (first === "--prisma" && rest.length > 0) return { kind: "prisma", args: rest };
  return undefined;
}

export type SuiteResult = { readonly passed: number; readonly failed: number };

/** Reads the `RESULT: N passed, M failed` line that db-kit's run_tests.sh prints last. */
export function parseSuiteResult(output: string): SuiteResult | undefined {
  const matches = [...output.matchAll(/^RESULT: (\d+) passed, (\d+) failed\s*$/gm)];
  const last = matches.at(-1);
  if (!last?.[1] || !last[2]) return undefined;
  return { passed: Number(last[1]), failed: Number(last[2]) };
}

export type SuiteVerdict = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/**
 * run_tests.sh exits 0 even when checks fail, so success is decided here from its output:
 * a RESULT line, no failures, and exactly the expected number of checks.
 */
export function judgeSuite(output: string): SuiteVerdict {
  const result = parseSuiteResult(output);
  if (!result)
    return { ok: false, reason: "the suite printed no RESULT line (did it run at all?)" };
  if (result.failed > 0) {
    return { ok: false, reason: `${result.failed} check${result.failed === 1 ? "" : "s"} failed` };
  }
  if (result.passed !== EXPECTED_CHECKS) {
    return {
      ok: false,
      reason: `expected ${EXPECTED_CHECKS} checks to pass but ${result.passed} did`,
    };
  }
  return { ok: true };
}
