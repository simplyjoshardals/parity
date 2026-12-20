import { describe, expect, it } from "vitest";
import { JOB_STATES, emptyStateCounts, parseJobState, toStateCounts } from "../src/job-stats.js";

describe("parseJobState", () => {
  it("knows the six pg-boss states", () => {
    expect([...JOB_STATES]).toEqual([
      "created",
      "retry",
      "active",
      "completed",
      "cancelled",
      "failed",
    ]);
    for (const state of JOB_STATES) expect(parseJobState(state)).toBe(state);
  });

  it("does not treat dead letter as a state", () => {
    expect(parseJobState("dead_letter")).toBeNull();
    expect(parseJobState("deadletter")).toBeNull();
  });

  it("rejects anything that is not exactly a state", () => {
    for (const value of ["", "Created", " active", null, undefined, 3, {}]) {
      expect(parseJobState(value)).toBeNull();
    }
  });
});

describe("toStateCounts", () => {
  it("returns every state, with zero where there are no rows", () => {
    const result = toStateCounts([]);
    expect(result).toEqual({ ok: true, counts: emptyStateCounts(), total: 0 });
  });

  it("adds up rows and keeps the total", () => {
    const result = toStateCounts([
      { state: "created", n: 3 },
      { state: "failed", n: 2 },
      { state: "created", n: 1 },
    ]);
    if (!result.ok) throw new Error("expected ok");
    expect(result.counts.created).toBe(4);
    expect(result.counts.failed).toBe(2);
    expect(result.counts.active).toBe(0);
    expect(result.total).toBe(6);
  });

  it("fails loudly on a state it does not know, so a pg-boss upgrade is noticed", () => {
    expect(toStateCounts([{ state: "paused", n: 1 }])).toEqual({
      ok: false,
      error: { kind: "unknown_state", state: "paused" },
    });
  });
});
