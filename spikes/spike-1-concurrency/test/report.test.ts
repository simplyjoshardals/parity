import { describe, expect, it } from "vitest";
import { formatMarkdownTable, formatTable, judge, retriesPerOk } from "../src/report.js";
import { emptyFailed, type RunSummary } from "../src/stats.js";

const CANDIDATE = { kind: "candidate", expectedFailures: [] } as const;
const CONTROL = { kind: "control", expectedFailures: [] } as const;
// What strategy 4 declares: losing a race to the unique index is its normal outcome.
const INDEX_ONLY = { kind: "candidate", expectedFailures: ["unique_violation"] } as const;

function summary(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    strategy: "for-update-ordered",
    workers: 4,
    indexOn: true,
    rounds: 20,
    attempts: 10_000,
    matched: 4_500,
    alreadyMatched: 5_500,
    recordNotFound: 0,
    failed: emptyFailed(),
    retriesDeadlock: 0,
    retriesSerialization: 0,
    doubleMatched: 0,
    emptyMatches: 0,
    accountingGap: 0,
    elapsedMs: 20_000,
    attemptsPerSecond: 500,
    p50Ms: 5,
    p95Ms: 12.34,
    p99Ms: 30,
    unknownErrorSample: null,
    ...overrides,
  };
}

describe("judge", () => {
  it("passes a clean candidate run, even when deadlocks were retried", () => {
    expect(judge(CANDIDATE, [summary({ retriesDeadlock: 3 })])).toEqual({
      pass: true,
      problems: [],
    });
  });

  it("fails a candidate with a double match", () => {
    const verdict = judge(CANDIDATE, [summary({ doubleMatched: 2 })]);
    expect(verdict.pass).toBe(false);
    expect(verdict.problems.join(" ")).toContain("two active matches");
  });

  it("fails a candidate with any attempt that ended in an error, and names the kind", () => {
    const failed = { ...emptyFailed(), unique_violation: 3 };
    const verdict = judge(CANDIDATE, [summary({ failed, matched: 4_497, alreadyMatched: 5_500 })]);
    expect(verdict.pass).toBe(false);
    expect(verdict.problems.join(" ")).toContain("unique_violation 3");
  });

  it("fails when matches are missing or unaccounted for", () => {
    expect(judge(CANDIDATE, [summary({ accountingGap: -1 })]).pass).toBe(false);
    expect(judge(CANDIDATE, [summary({ matched: 1 })]).pass).toBe(false);
    expect(judge(CANDIDATE, [summary({ emptyMatches: 1 })]).pass).toBe(false);
  });

  it("fails on an unclassified error and shows its message", () => {
    const failed = { ...emptyFailed(), unknown: 1 };
    const verdict = judge(CANDIDATE, [
      summary({ failed, matched: 4_499, unknownErrorSample: "relation does not exist" }),
    ]);
    expect(verdict.problems.join(" ")).toContain("relation does not exist");
  });

  it("judges a control only on the harness itself: double matches are the point", () => {
    expect(judge(CONTROL, [summary({ doubleMatched: 27 })]).pass).toBe(true);
    expect(judge(CONTROL, [summary({ accountingGap: 2 })]).pass).toBe(false);
  });
});

describe("judge, for a strategy that expects some errors", () => {
  it("does not fail a run for the error kinds the strategy declares, and still counts them", () => {
    const failed = { ...emptyFailed(), unique_violation: 120 };
    const run = summary({ failed, matched: 4_500, alreadyMatched: 5_380 });
    expect(judge(INDEX_ONLY, [run])).toEqual({ pass: true, problems: [] });
    // The same run is a failure for a strategy that did not declare it.
    expect(judge(CANDIDATE, [run]).pass).toBe(false);
  });

  it("still fails on every other error kind", () => {
    const failed = { ...emptyFailed(), unique_violation: 10, deadlock: 2 };
    const verdict = judge(INDEX_ONLY, [summary({ failed, matched: 4_500, alreadyMatched: 5_488 })]);
    expect(verdict.pass).toBe(false);
    expect(verdict.problems.join(" ")).toContain("deadlock 2");
    expect(verdict.problems.join(" ")).not.toContain("unique_violation");
  });

  it("still fails on a double match, which is what the index being off looks like", () => {
    const failed = { ...emptyFailed(), unique_violation: 0 };
    const verdict = judge(INDEX_ONLY, [summary({ failed, doubleMatched: 14 })]);
    expect(verdict.pass).toBe(false);
    expect(verdict.problems.join(" ")).toContain("two active matches");
  });
});

describe("retriesPerOk", () => {
  it("divides all retries by the attempts that did not end in an error", () => {
    const failed = { ...emptyFailed(), deadlock: 100 };
    const s = summary({
      attempts: 1_000,
      failed,
      retriesDeadlock: 90,
      retriesSerialization: 270,
    });
    expect(retriesPerOk(s)).toBeCloseTo(360 / 900, 10);
  });

  it("is 0 when nothing was retried, and when no attempt succeeded", () => {
    expect(retriesPerOk(summary())).toBe(0);
    const allFailed = { ...emptyFailed(), unknown: 10_000 };
    expect(retriesPerOk(summary({ failed: allFailed, retriesDeadlock: 5 }))).toBe(0);
  });
});

describe("formatTable", () => {
  it("prints a header and one aligned row per summary", () => {
    const lines = formatTable([summary({ workers: 2 }), summary({ workers: 16 })]).split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("workers");
    expect(lines[0]).toContain("p95 ms");
    expect(new Set(lines.map((line) => line.length)).size).toBe(1);
    expect(lines[2]).toContain("12.3");
  });
});

describe("formatTable columns", () => {
  it("shows both kinds of retry and the retries per ok attempt", () => {
    const [header, row] = formatTable([
      summary({ attempts: 1_000, matched: 400, alreadyMatched: 600, retriesSerialization: 250 }),
    ]).split("\n");
    expect(header).toContain("conflict retries");
    expect(header).toContain("retries/ok");
    expect(row).toContain("0.250");
  });
});

describe("formatMarkdownTable", () => {
  it("prints a header, a right-aligned separator and one row per summary", () => {
    const lines = formatMarkdownTable([summary({ workers: 2 }), summary({ workers: 16 })]).split(
      "\n",
    );
    expect(lines).toHaveLength(4);
    for (const line of lines) {
      expect(line.startsWith("| ")).toBe(true);
      expect(line.endsWith(" |")).toBe(true);
    }
    expect(lines[0]).toContain("| workers |");
    expect(
      lines[1]
        ?.replaceAll("|", "")
        .trim()
        .split(/\s+/)
        .every((c) => c === "---:"),
    ).toBe(true);
    expect(lines[3]?.startsWith("| 16 |")).toBe(true);
    // Every line has the same number of cells.
    expect(new Set(lines.map((line) => line.split("|").length)).size).toBe(1);
  });
});
