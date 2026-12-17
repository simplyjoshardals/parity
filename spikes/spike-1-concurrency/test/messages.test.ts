import { describe, expect, it } from "vitest";
import { childMessageSchema, parentMessageSchema } from "../src/messages.js";
import { emptyFailed } from "../src/stats.js";

const init = {
  type: "init",
  workerIndex: 0,
  strategy: "for-update-ordered",
  leg: "internal_to_provider",
  seed: 1,
  maxRetries: 5,
};

const stats = {
  attempts: 1,
  matched: 1,
  alreadyMatched: 0,
  recordNotFound: 0,
  failed: emptyFailed(),
  retries: { deadlock: 0, serialization_failure: 0 },
  latenciesMs: [1.5],
  unknownErrorSample: null,
};

describe("parentMessageSchema", () => {
  it("accepts the three messages the harness sends", () => {
    expect(parentMessageSchema.safeParse(init).success).toBe(true);
    expect(parentMessageSchema.safeParse({ type: "round", round: 0, attempts: 25 }).success).toBe(
      true,
    );
    expect(parentMessageSchema.safeParse({ type: "shutdown" }).success).toBe(true);
  });

  it.each([
    ["an unknown type", { type: "explode" }],
    ["no type", {}],
    ["null", null],
    ["a string", "round"],
    ["a negative attempt count", { type: "round", round: 0, attempts: -1 }],
    ["a fractional round", { type: "round", round: 0.5, attempts: 1 }],
    ["an unknown strategy", { ...init, strategy: "magic" }],
    ["an unknown leg", { ...init, leg: "nowhere" }],
    ["too many retries", { ...init, maxRetries: 21 }],
  ])("rejects %s", (_label, message) => {
    expect(parentMessageSchema.safeParse(message).success).toBe(false);
  });
});

describe("childMessageSchema", () => {
  it("accepts ready, round_done and fatal", () => {
    expect(childMessageSchema.safeParse({ type: "ready", records: 1000 }).success).toBe(true);
    expect(childMessageSchema.safeParse({ type: "round_done", round: 0, stats }).success).toBe(
      true,
    );
    expect(childMessageSchema.safeParse({ type: "fatal", message: "x" }).success).toBe(true);
  });

  it("rejects stats with a missing counter or a negative latency", () => {
    const missing = Object.fromEntries(Object.entries(stats).filter(([key]) => key !== "matched"));
    expect(
      childMessageSchema.safeParse({ type: "round_done", round: 0, stats: missing }).success,
    ).toBe(false);
    expect(
      childMessageSchema.safeParse({
        type: "round_done",
        round: 0,
        stats: { ...stats, latenciesMs: [-1] },
      }).success,
    ).toBe(false);
  });
});
