import { describe, expect, it } from "vitest";
import { MAX_DEDUPE_KEY_LENGTH, isUuid, parseDedupe } from "../src/validate.js";

describe("parseDedupe", () => {
  it("accepts no dedupe at all", () => {
    expect(parseDedupe(undefined)).toEqual({ ok: true, value: undefined });
  });

  it("accepts a key alone, and a key with a window", () => {
    expect(parseDedupe({ key: "event:1" })).toEqual({ ok: true, value: { key: "event:1" } });
    expect(parseDedupe({ key: "event:1", windowSeconds: 300 })).toEqual({
      ok: true,
      value: { key: "event:1", windowSeconds: 300 },
    });
  });

  it.each(["", "   "])("refuses the empty key %j", (key) => {
    expect(parseDedupe({ key })).toMatchObject({ ok: false, error: { kind: "invalid_dedupe" } });
  });

  it("refuses a key longer than the limit and accepts one at the limit", () => {
    expect(parseDedupe({ key: "k".repeat(MAX_DEDUPE_KEY_LENGTH + 1) }).ok).toBe(false);
    expect(parseDedupe({ key: "k".repeat(MAX_DEDUPE_KEY_LENGTH) }).ok).toBe(true);
  });

  it.each([0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "refuses windowSeconds %j",
    (windowSeconds) => {
      expect(parseDedupe({ key: "k", windowSeconds })).toMatchObject({ ok: false });
    },
  );
});

describe("isUuid", () => {
  it("accepts a UUID in either case", () => {
    expect(isUuid("3b1f0c52-9d8e-4a77-b0a2-6f5d4c3b2a10")).toBe(true);
    expect(isUuid("3B1F0C52-9D8E-4A77-B0A2-6F5D4C3B2A10")).toBe(true);
  });

  it.each([
    "",
    "not-a-uuid",
    "3b1f0c52-9d8e-4a77-b0a2-6f5d4c3b2a1",
    "3b1f0c52 9d8e 4a77 b0a2 6f5d4c3b2a10",
    "'; DROP TABLE x;--",
  ])("refuses %j", (value) => {
    expect(isUuid(value)).toBe(false);
  });
});
