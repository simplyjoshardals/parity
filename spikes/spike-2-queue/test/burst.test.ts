import { describe, expect, it } from "vitest";
import {
  parseWebhookBody,
  statusForEnqueueError,
  summariseBurst,
  type BurstOutcome,
} from "../src/burst.js";

describe("parseWebhookBody", () => {
  it("accepts a plain ref", () => {
    expect(parseWebhookBody({ ref: "order-1.a_b" })).toEqual({ ok: true, ref: "order-1.a_b" });
  });

  it("rejects what is not an object", () => {
    for (const body of [null, undefined, "x", 3, [], [{ ref: "a" }]]) {
      expect(parseWebhookBody(body)).toEqual({ ok: false, reason: "not_an_object" });
    }
  });

  it("rejects a missing ref and a bad ref", () => {
    expect(parseWebhookBody({})).toEqual({ ok: false, reason: "ref_missing" });
    for (const ref of ["", " ", "a b", "a/b", "x".repeat(65), 5, null, {}]) {
      expect(parseWebhookBody({ ref })).toEqual({ ok: false, reason: "ref_invalid" });
    }
  });
});

describe("statusForEnqueueError", () => {
  it("treats a replay as success, a bad dedupe as the caller's fault, the rest as ours", () => {
    expect(statusForEnqueueError({ kind: "duplicate_ref" })).toBe(200);
    expect(statusForEnqueueError({ kind: "duplicate_job" })).toBe(200);
    expect(statusForEnqueueError({ kind: "transaction_failed", message: "x" })).toBe(503);
    expect(statusForEnqueueError({ kind: "enqueue_failed", message: "x" })).toBe(503);
    expect(statusForEnqueueError({ kind: "no_job_created" })).toBe(503);
  });
});

describe("summariseBurst", () => {
  const response = (status: number, ms: number): BurstOutcome => ({ kind: "response", status, ms });

  it("counts by class and reads percentiles", () => {
    const outcomes: BurstOutcome[] = [
      ...Array.from({ length: 8 }, (_, i) => response(202, 10 + i)),
      response(400, 5),
      response(503, 900),
      { kind: "network_error", ms: 1000 },
    ];
    const summary = summariseBurst(outcomes);
    expect(summary.total).toBe(11);
    expect(summary.accepted).toBe(8);
    expect(summary.clientErrors).toBe(1);
    expect(summary.serverErrors).toBe(1);
    expect(summary.networkErrors).toBe(1);
    expect(summary.maxMs).toBe(1000);
    expect(summary.p50Ms).toBe(14);
  });

  it("handles an empty burst", () => {
    expect(summariseBurst([])).toEqual({
      total: 0,
      accepted: 0,
      clientErrors: 0,
      serverErrors: 0,
      networkErrors: 0,
      p50Ms: 0,
      p95Ms: 0,
      maxMs: 0,
    });
  });

  it("counts a redirect-class status as a server-side oddity, never as accepted", () => {
    expect(summariseBurst([response(302, 1)]).accepted).toBe(0);
  });
});
