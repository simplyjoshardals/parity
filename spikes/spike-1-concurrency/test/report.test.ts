import { describe, expect, it } from "vitest";
import { formatTable, judge } from "../src/report.js";
import { emptyFailed, type RunSummary } from "../src/stats.js";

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
    expect(judge("candidate", [summary({ retriesDeadlock: 3 })])).toEqual({
      pass: true,
      problems: [],
    });
  });

  it("fails a candidate with a double match", () => {
    const verdict = judge("candidate", [summary({ doubleMatched: 2 })]);
    expect(verdict.pass).toBe(false);
    expect(verdict.problems.join(" ")).toContain("two active matches");
  });

  it("fails a candidate with any attempt that ended in an error, and names the kind", () => {
    const failed = { ...emptyFailed(), unique_violation: 3 };
    const verdict = judge("candidate", [
      summary({ failed, matched: 4_497, alreadyMatched: 5_500 }),
    ]);
    expect(verdict.pass).toBe(false);
    expect(verdict.problems.join(" ")).toContain("unique_violation 3");
  });

  it("fails when matches are missing or unaccounted for", () => {
    expect(judge("candidate", [summary({ accountingGap: -1 })]).pass).toBe(false);
    expect(judge("candidate", [summary({ matched: 1 })]).pass).toBe(false);
    expect(judge("candidate", [summary({ emptyMatches: 1 })]).pass).toBe(false);
  });

  it("fails on an unclassified error and shows its message", () => {
    const failed = { ...emptyFailed(), unknown: 1 };
    const verdict = judge("candidate", [
      summary({ failed, matched: 4_499, unknownErrorSample: "relation does not exist" }),
    ]);
    expect(verdict.problems.join(" ")).toContain("relation does not exist");
  });

  it("judges a control only on the harness itself: double matches are the point", () => {
    expect(judge("control", [summary({ doubleMatched: 27 })]).pass).toBe(true);
    expect(judge("control", [summary({ accountingGap: 2 })]).pass).toBe(false);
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
