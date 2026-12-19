// Spike 2B (T0b.10): how long pg-boss may wait before a retry, as a window [min, max] in seconds.
//
// pg-boss documents (types.d.ts, `retryBackoff`) the delay as
//   min(retryDelayMax, retryDelay * (2^n / 2 + 2^n / 2 * random()))   with n = min(16, retries so far)
// and `random()` is in [0, 1), so the delay lies in [retryDelay * 2^n / 2, retryDelay * 2^n].
// Without backoff the delay is exactly `retryDelay`. With backoff and a `retryDelay` of 0, pg-boss
// starts from 1 ("Sets initial retryDelay to 1 if not set").
//
// This is NOT pg-boss's code: it is the documented formula, turned into a window so a test can
// check real, jittered gaps against it. If pg-boss changes its formula, the test fails.

export interface RetryPolicy {
  readonly retryDelay: number;
  readonly retryBackoff: boolean;
  /** Seconds. Only used with backoff. Absent means no cap. */
  readonly retryDelayMax?: number;
}

export interface DelayWindow {
  readonly minSeconds: number;
  readonly maxSeconds: number;
}

export type BackoffError = { readonly kind: "invalid_policy"; readonly reason: string };

export type BackoffResult =
  | { readonly ok: true; readonly window: DelayWindow }
  | { readonly ok: false; readonly error: BackoffError };

const MAX_EXPONENT = 16;

/** `retryNumber` is 1 for the wait before the first retry, 2 before the second, and so on. */
export function retryDelayWindow(policy: RetryPolicy, retryNumber: number): BackoffResult {
  const invalid = (reason: string): BackoffResult => ({
    ok: false,
    error: { kind: "invalid_policy", reason },
  });

  if (!Number.isInteger(retryNumber) || retryNumber < 1) {
    return invalid("retryNumber must be a whole number of at least 1");
  }
  if (!Number.isFinite(policy.retryDelay) || policy.retryDelay < 0) {
    return invalid("retryDelay must be a number of at least 0");
  }
  const cap = policy.retryDelayMax;
  if (cap !== undefined && (!Number.isFinite(cap) || cap < 0)) {
    return invalid("retryDelayMax must be a number of at least 0");
  }

  if (!policy.retryBackoff) {
    return { ok: true, window: { minSeconds: policy.retryDelay, maxSeconds: policy.retryDelay } };
  }

  const base = policy.retryDelay === 0 ? 1 : policy.retryDelay;
  const factor = 2 ** Math.min(MAX_EXPONENT, retryNumber);
  const clamp = (seconds: number): number => (cap === undefined ? seconds : Math.min(cap, seconds));
  return {
    ok: true,
    window: { minSeconds: clamp((base * factor) / 2), maxSeconds: clamp(base * factor) },
  };
}
