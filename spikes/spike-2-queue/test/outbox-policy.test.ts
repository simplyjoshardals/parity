import { describe, expect, it } from "vitest";
import {
  MAX_BATCH_SIZE,
  MAX_ERROR_LENGTH,
  decideAfterFailure,
  describeFailure,
  parseClaimSettings,
  parseOutboxPolicy,
  parseTopic,
  type OutboxPolicy,
} from "../src/outbox-policy.js";

const policy: OutboxPolicy = {
  retryLimit: 2,
  retryDelay: 1,
  retryBackoff: true,
  leaseSeconds: 2,
  batchSize: 1,
};

function decide(p: OutboxPolicy, attempts: number, random: number) {
  const result = decideAfterFailure(p, attempts, random);
  if (!result.ok) throw new Error(`expected a decision, got ${result.error.reason}`);
  return result.decision;
}

describe("parseTopic", () => {
  it("accepts the names the crash worker accepts", () => {
    for (const name of ["spike2d-orders", "a", "A.b_c-1", "x".repeat(63)]) {
      expect(parseTopic(name)).toEqual({ ok: true, value: name });
    }
  });

  it("rejects empty, spaced, quoted, leading-punctuation and too-long names", () => {
    for (const name of ["", " a", "a b", "a'b", "-a", ".a", "a;DROP TABLE x", "x".repeat(64)]) {
      const result = parseTopic(name);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe("invalid_topic");
    }
  });
});

describe("parseClaimSettings", () => {
  it("accepts a lease of at least 1 second and a batch from 1 to the maximum", () => {
    expect(parseClaimSettings({ leaseSeconds: 1, batchSize: 1 }).ok).toBe(true);
    expect(parseClaimSettings({ leaseSeconds: 30.5, batchSize: MAX_BATCH_SIZE }).ok).toBe(true);
  });

  it("rejects anything else", () => {
    const bad = [
      { leaseSeconds: 0.5, batchSize: 1 },
      { leaseSeconds: 0, batchSize: 1 },
      { leaseSeconds: -1, batchSize: 1 },
      { leaseSeconds: Number.NaN, batchSize: 1 },
      { leaseSeconds: Infinity, batchSize: 1 },
      { leaseSeconds: 2, batchSize: 0 },
      { leaseSeconds: 2, batchSize: 1.5 },
      { leaseSeconds: 2, batchSize: MAX_BATCH_SIZE + 1 },
    ];
    for (const settings of bad) {
      const result = parseClaimSettings(settings);
      expect(result.ok, JSON.stringify(settings)).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe("invalid_policy");
    }
  });
});

describe("parseOutboxPolicy", () => {
  it("accepts a normal policy, with and without a delay cap", () => {
    expect(parseOutboxPolicy(policy).ok).toBe(true);
    expect(parseOutboxPolicy({ ...policy, retryDelayMax: 30 }).ok).toBe(true);
    expect(parseOutboxPolicy({ ...policy, retryLimit: 0 }).ok).toBe(true);
  });

  it("rejects a bad retry limit, delay, cap, lease or batch", () => {
    const bad: OutboxPolicy[] = [
      { ...policy, retryLimit: -1 },
      { ...policy, retryLimit: 1.5 },
      { ...policy, retryDelay: -1 },
      { ...policy, retryDelay: Number.NaN },
      { ...policy, retryDelayMax: -1 },
      { ...policy, leaseSeconds: 0 },
      { ...policy, batchSize: 0 },
    ];
    for (const candidate of bad) {
      expect(parseOutboxPolicy(candidate).ok, JSON.stringify(candidate)).toBe(false);
    }
  });
});

describe("decideAfterFailure", () => {
  it("retries while attempts are within the limit and goes dead after that", () => {
    // retryLimit 2 means 3 attempts: failures 1 and 2 retry, failure 3 is dead.
    expect(decide(policy, 1, 0).kind).toBe("retry");
    expect(decide(policy, 2, 0).kind).toBe("retry");
    expect(decide(policy, 3, 0)).toEqual({ kind: "dead" });
    expect(decide(policy, 9, 0)).toEqual({ kind: "dead" });
  });

  it("with a retry limit of 0 the first failure is dead", () => {
    expect(decide({ ...policy, retryLimit: 0 }, 1, 0.5)).toEqual({ kind: "dead" });
  });

  it("picks the point in the backoff window that the random number says", () => {
    // retry 1 window is [1, 2] seconds, retry 2 is [2, 4] (the pg-boss formula, src/backoff.ts).
    expect(decide(policy, 1, 0)).toEqual({ kind: "retry", delaySeconds: 1 });
    expect(decide(policy, 1, 0.5)).toEqual({ kind: "retry", delaySeconds: 1.5 });
    expect(decide(policy, 2, 0)).toEqual({ kind: "retry", delaySeconds: 2 });
    const nearTop = decide(policy, 2, 0.999);
    expect(
      nearTop.kind === "retry" && nearTop.delaySeconds > 3.99 && nearTop.delaySeconds < 4,
    ).toBe(true);
  });

  it("without backoff the delay is exactly retryDelay, whatever the random number is", () => {
    const flat = { ...policy, retryBackoff: false, retryDelay: 5 };
    expect(decide(flat, 1, 0)).toEqual({ kind: "retry", delaySeconds: 5 });
    expect(decide(flat, 2, 0.9)).toEqual({ kind: "retry", delaySeconds: 5 });
  });

  it("honours the cap", () => {
    const capped = { ...policy, retryLimit: 10, retryDelayMax: 3 };
    expect(decide(capped, 5, 0.9)).toEqual({ kind: "retry", delaySeconds: 3 });
  });

  it("returns a typed error for attempts or random that make no sense", () => {
    for (const [attempts, random] of [
      [0, 0],
      [-1, 0],
      [1.5, 0],
      [1, -0.1],
      [1, 1],
      [1, Number.NaN],
    ] as const) {
      const result = decideAfterFailure(policy, attempts, random);
      expect(result.ok, `${String(attempts)} ${String(random)}`).toBe(false);
    }
  });
});

describe("describeFailure", () => {
  it("keeps the message and drops the stack", () => {
    const error = new Error("card declined");
    expect(describeFailure(error)).toBe("card declined");
    expect(describeFailure(error)).not.toContain("at ");
  });

  it("accepts things that are not errors", () => {
    expect(describeFailure("plain text")).toBe("plain text");
    expect(describeFailure(42)).toBe("42");
    expect(describeFailure(null)).toBe("null");
  });

  it("never returns an empty string", () => {
    expect(describeFailure(new Error(""))).toBe("unknown error");
    expect(describeFailure("   ")).toBe("unknown error");
  });

  it("cuts a long message to the limit and marks the cut", () => {
    const text = describeFailure(new Error("x".repeat(5000)));
    expect(text).toHaveLength(MAX_ERROR_LENGTH);
    expect(text.endsWith("…")).toBe(true);
    expect(describeFailure(new Error("y".repeat(MAX_ERROR_LENGTH)))).toHaveLength(MAX_ERROR_LENGTH);
  });
});
