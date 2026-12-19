import { describe, expect, it } from "vitest";
import { retryDelayWindow, type RetryPolicy } from "../src/backoff.js";

function window(policy: RetryPolicy, retryNumber: number): { min: number; max: number } {
  const result = retryDelayWindow(policy, retryNumber);
  if (!result.ok) throw new Error(`expected a window, got ${result.error.reason}`);
  return { min: result.window.minSeconds, max: result.window.maxSeconds };
}

describe("retryDelayWindow", () => {
  it("is exactly retryDelay without backoff, on every retry", () => {
    const policy = { retryDelay: 5, retryBackoff: false };
    expect(window(policy, 1)).toEqual({ min: 5, max: 5 });
    expect(window(policy, 4)).toEqual({ min: 5, max: 5 });
  });

  it("doubles with backoff: retry n lies in [delay * 2^n / 2, delay * 2^n]", () => {
    const policy = { retryDelay: 1, retryBackoff: true };
    expect(window(policy, 1)).toEqual({ min: 1, max: 2 });
    expect(window(policy, 2)).toEqual({ min: 2, max: 4 });
    expect(window(policy, 3)).toEqual({ min: 4, max: 8 });
    expect(window({ retryDelay: 3, retryBackoff: true }, 2)).toEqual({ min: 6, max: 12 });
  });

  it("starts from 1 second when backoff is on and retryDelay is 0", () => {
    expect(window({ retryDelay: 0, retryBackoff: true }, 1)).toEqual({ min: 1, max: 2 });
  });

  it("caps both ends at retryDelayMax", () => {
    const policy = { retryDelay: 1, retryBackoff: true, retryDelayMax: 3 };
    expect(window(policy, 2)).toEqual({ min: 2, max: 3 });
    expect(window(policy, 5)).toEqual({ min: 3, max: 3 });
  });

  it("ignores retryDelayMax without backoff", () => {
    expect(window({ retryDelay: 10, retryBackoff: false, retryDelayMax: 3 }, 1)).toEqual({
      min: 10,
      max: 10,
    });
  });

  it("stops growing after 16 doublings", () => {
    const policy = { retryDelay: 1, retryBackoff: true };
    expect(window(policy, 16)).toEqual(window(policy, 40));
  });

  it.each([0, -1, 1.5, Number.NaN])("refuses retryNumber %j", (retryNumber) => {
    expect(retryDelayWindow({ retryDelay: 1, retryBackoff: true }, retryNumber)).toMatchObject({
      ok: false,
      error: { kind: "invalid_policy" },
    });
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])("refuses retryDelay %j", (retryDelay) => {
    expect(retryDelayWindow({ retryDelay, retryBackoff: true }, 1)).toMatchObject({ ok: false });
  });

  it("refuses a negative retryDelayMax", () => {
    const policy = { retryDelay: 1, retryBackoff: true, retryDelayMax: -2 };
    expect(retryDelayWindow(policy, 1)).toMatchObject({ ok: false });
  });
});
