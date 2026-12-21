import { describe, expect, it } from "vitest";
import { formatTimings, percentile, summariseTimings, throughputPerSecond } from "../src/stats.js";

describe("percentile", () => {
  it("uses the nearest rank", () => {
    const sorted = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(percentile(sorted, 0.5)).toBe(50);
    expect(percentile(sorted, 0.95)).toBe(100);
    expect(percentile(sorted, 0.1)).toBe(10);
    expect(percentile(sorted, 1)).toBe(100);
  });

  it("handles one sample and none", () => {
    expect(percentile([7], 0.95)).toBe(7);
    expect(percentile([], 0.5)).toBe(0);
  });
});

describe("summariseTimings", () => {
  it("summarises unsorted samples", () => {
    const result = summariseTimings([30, 10, 20, 40]);
    if (!result.ok) throw new Error("expected a summary");
    expect(result.summary).toEqual({
      count: 4,
      minMs: 10,
      p50Ms: 20,
      p95Ms: 40,
      maxMs: 40,
      meanMs: 25,
    });
  });

  it("does not change the list it was given", () => {
    const samples = [3, 1, 2];
    summariseTimings(samples);
    expect(samples).toEqual([3, 1, 2]);
  });

  it("returns typed errors for no samples and for samples that are not valid durations", () => {
    expect(summariseTimings([])).toEqual({ ok: false, error: { kind: "no_samples" } });
    for (const bad of [Number.NaN, -1, Infinity]) {
      expect(summariseTimings([1, bad])).toEqual({ ok: false, error: { kind: "invalid_sample" } });
    }
  });
});

describe("formatTimings and throughputPerSecond", () => {
  it("formats one readable line", () => {
    const result = summariseTimings([1, 2, 3]);
    if (!result.ok) throw new Error("expected a summary");
    expect(formatTimings("enqueue", result.summary)).toBe(
      "enqueue: n=3 p50=2.0ms p95=3.0ms mean=2.0ms min=1.0ms max=3.0ms",
    );
  });

  it("converts a count and a duration to jobs per second, and refuses a zero duration", () => {
    expect(throughputPerSecond(1000, 2000)).toBe(500);
    expect(throughputPerSecond(10, 0)).toBe(0);
    expect(throughputPerSecond(10, -5)).toBe(0);
  });
});
