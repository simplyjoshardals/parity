import { describe, expect, it } from "vitest";
import {
  attemptsAccountedFor,
  emptyFailed,
  percentile,
  summarizeRun,
  type RoundResult,
} from "../src/stats.js";
import type { RoundStats } from "../src/types.js";

function worker(overrides: Partial<RoundStats> = {}): RoundStats {
  return {
    attempts: 10,
    matched: 4,
    alreadyMatched: 5,
    recordNotFound: 0,
    failed: { ...emptyFailed(), unique_violation: 1 },
    retries: { deadlock: 2, serialization_failure: 0 },
    latenciesMs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    unknownErrorSample: null,
    ...overrides,
  };
}

function round(workers: RoundStats[], matches: number, doubleMatched = 0): RoundResult {
  return {
    workers,
    audit: { doubleMatched, matches, activeItems: matches * 2, emptyMatches: 0 },
    elapsedMs: 500,
  };
}

describe("percentile", () => {
  it("uses the nearest rank", () => {
    const values = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(percentile(values, 50)).toBe(50);
    expect(percentile(values, 95)).toBe(100);
    expect(percentile(values, 10)).toBe(10);
  });

  it("does not need sorted input and does not reorder it", () => {
    const values = [30, 10, 20];
    expect(percentile(values, 50)).toBe(20);
    expect(values).toEqual([30, 10, 20]);
  });

  it("handles one value, and none", () => {
    expect(percentile([7], 99)).toBe(7);
    expect(percentile([], 50)).toBe(0);
  });
});

describe("summarizeRun", () => {
  it("adds up workers and rounds", () => {
    const summary = summarizeRun({
      strategy: "for-update-ordered",
      workers: 2,
      indexOn: true,
      rounds: [round([worker(), worker()], 8), round([worker(), worker()], 8)],
    });
    expect(summary).toMatchObject({
      workers: 2,
      rounds: 2,
      attempts: 40,
      matched: 16,
      alreadyMatched: 20,
      retriesDeadlock: 8,
      elapsedMs: 1000,
      accountingGap: 0,
      doubleMatched: 0,
    });
    expect(summary.failed.unique_violation).toBe(4);
    expect(summary.attemptsPerSecond).toBeCloseTo(40);
    expect(summary.p50Ms).toBe(5);
    expect(summary.p95Ms).toBe(10);
    expect(attemptsAccountedFor(summary)).toBe(true);
  });

  it("shows a gap when the workers and the database disagree about matches", () => {
    const summary = summarizeRun({
      strategy: "x",
      workers: 1,
      indexOn: true,
      rounds: [round([worker()], 3)],
    });
    expect(summary.accountingGap).toBe(1);
  });

  it("sums double matches from the audits", () => {
    const summary = summarizeRun({
      strategy: "x",
      workers: 1,
      indexOn: false,
      rounds: [round([worker()], 4, 2), round([worker()], 4, 3)],
    });
    expect(summary.doubleMatched).toBe(5);
  });

  it("keeps the first unknown error message", () => {
    const summary = summarizeRun({
      strategy: "x",
      workers: 2,
      indexOn: true,
      rounds: [
        round(
          [worker({ unknownErrorSample: "first" }), worker({ unknownErrorSample: "second" })],
          8,
        ),
      ],
    });
    expect(summary.unknownErrorSample).toBe("first");
  });

  it("does not divide by zero with no rounds", () => {
    const summary = summarizeRun({ strategy: "x", workers: 1, indexOn: true, rounds: [] });
    expect(summary.attemptsPerSecond).toBe(0);
    expect(summary.p95Ms).toBe(0);
  });

  it("notices an attempt that ended as nothing", () => {
    const summary = summarizeRun({
      strategy: "x",
      workers: 1,
      indexOn: true,
      rounds: [round([worker({ attempts: 11 })], 4)],
    });
    expect(attemptsAccountedFor(summary)).toBe(false);
  });
});
