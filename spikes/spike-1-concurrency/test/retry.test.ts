import { describe, expect, it } from "vitest";
import { runWithRetry, type RetryPolicy } from "../src/retry.js";

const deadlock = { code: "40P01" };

function policy(overrides: Partial<RetryPolicy> = {}): { policy: RetryPolicy; sleeps: number[] } {
  const sleeps: number[] = [];
  return {
    sleeps,
    policy: {
      maxRetries: 3,
      baseDelayMs: 10,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      random: () => 0.5, // jitter factor 1.0, so delays are exactly base * 2^n
      ...overrides,
    },
  };
}

/** An operation that throws the given errors in order, then returns "done". */
function flaky(...errors: unknown[]): { run: () => Promise<string>; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    run: () => {
      const error = errors[calls];
      calls += 1;
      return error === undefined ? Promise.resolve("done") : Promise.reject(error);
    },
  };
}

describe("runWithRetry", () => {
  it("returns the value with no retries when the first try works", async () => {
    const { policy: p, sleeps } = policy();
    const op = flaky();
    expect(await runWithRetry(op.run, p)).toEqual({ ok: true, value: "done", retries: [] });
    expect(sleeps).toEqual([]);
  });

  it("retries a deadlock and reports it, backing off exponentially", async () => {
    const { policy: p, sleeps } = policy();
    const op = flaky(deadlock, deadlock);
    expect(await runWithRetry(op.run, p)).toEqual({
      ok: true,
      value: "done",
      retries: ["deadlock", "deadlock"],
    });
    expect(op.calls()).toBe(3);
    expect(sleeps).toEqual([10, 20]);
  });

  it("retries a serialization failure too", async () => {
    const op = flaky({ code: "40001" });
    const result = await runWithRetry(op.run, policy().policy);
    expect(result).toMatchObject({ ok: true, retries: ["serialization_failure"] });
  });

  it("gives up after maxRetries and returns the last error with its kind", async () => {
    const op = flaky(deadlock, deadlock, deadlock, deadlock, deadlock);
    const result = await runWithRetry(op.run, policy({ maxRetries: 3 }).policy);
    expect(result).toMatchObject({ ok: false, kind: "deadlock", error: deadlock });
    expect(result.retries).toHaveLength(3);
    expect(op.calls()).toBe(4);
  });

  it("does not retry at all when maxRetries is 0", async () => {
    const op = flaky(deadlock);
    const result = await runWithRetry(op.run, policy({ maxRetries: 0 }).policy);
    expect(result).toMatchObject({ ok: false, kind: "deadlock", retries: [] });
    expect(op.calls()).toBe(1);
  });

  it.each([
    ["a unique violation", { code: "23505" }, "unique_violation"],
    ["a transaction timeout", { code: "P2028" }, "transaction_timeout"],
    ["an unknown error", new Error("boom"), "unknown"],
  ])("does not retry %s", async (_label, error, kind) => {
    const op = flaky(error);
    const result = await runWithRetry(op.run, policy().policy);
    expect(result).toMatchObject({ ok: false, kind, retries: [] });
    expect(op.calls()).toBe(1);
  });

  it("jitters the delay between half and one and a half times the base", async () => {
    const low = policy({ random: () => 0 });
    const high = policy({ random: () => 1 });
    await runWithRetry(flaky(deadlock).run, low.policy);
    await runWithRetry(flaky(deadlock).run, high.policy);
    expect(low.sleeps).toEqual([5]);
    expect(high.sleeps).toEqual([15]);
  });
});
