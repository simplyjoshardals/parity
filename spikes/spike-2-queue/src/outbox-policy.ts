// Spike 2D (T0b.12): the pure rules of the outbox. No database, no clock, no randomness of its own,
// so every decision here is unit-tested. The relay (src/outbox-relay.ts) only runs the SQL.
//
// The retry rules mean the same as pg-boss's, on purpose, so the two paths can be compared like for
// like: `retryLimit` counts RETRIES (retryLimit 2 allows 3 attempts), and the wait before retry n
// follows the documented pg-boss formula, which src/backoff.ts already turns into a window. The
// outbox picks a point in that window with a random number that the caller passes in.
import { retryDelayWindow, type BackoffError, type RetryPolicy } from "./backoff.js";

export interface OutboxPolicy {
  /** Retries after the first attempt. 0 means one attempt and then dead. */
  readonly retryLimit: number;
  /** Seconds. */
  readonly retryDelay: number;
  readonly retryBackoff: boolean;
  /** Seconds. Only used with backoff. Absent means no cap. */
  readonly retryDelayMax?: number;
  /** How long a claim lasts. A handler that takes longer loses its claim (see `lease_lost`). */
  readonly leaseSeconds: number;
  /** Rows taken per claim. */
  readonly batchSize: number;
}

export interface ClaimSettings {
  readonly leaseSeconds: number;
  readonly batchSize: number;
}

/** The lease the crash child takes. Short, so a crash test does not wait long for the expiry. */
export const OUTBOX_CRASH_LEASE_SECONDS = 2;
export const MAX_BATCH_SIZE = 100;
export const MAX_ERROR_LENGTH = 500;
/** The same rule as the crash worker's queue name, so one name works on both paths. */
const TOPIC = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

export type PolicyError = { readonly kind: "invalid_policy"; readonly reason: string };
export type TopicError = { readonly kind: "invalid_topic"; readonly reason: string };

export type TopicResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: TopicError };

export type ClaimSettingsResult =
  | { readonly ok: true; readonly value: ClaimSettings }
  | { readonly ok: false; readonly error: PolicyError };

export type PolicyResult =
  | { readonly ok: true; readonly value: OutboxPolicy }
  | { readonly ok: false; readonly error: PolicyError };

export function parseTopic(input: string): TopicResult {
  if (!TOPIC.test(input)) {
    return {
      ok: false,
      error: {
        kind: "invalid_topic",
        reason: "use letters, digits, dot, dash or underscore, at most 63 characters",
      },
    };
  }
  return { ok: true, value: input };
}

function invalid(reason: string): { readonly ok: false; readonly error: PolicyError } {
  return { ok: false, error: { kind: "invalid_policy", reason } };
}

export function parseClaimSettings(input: ClaimSettings): ClaimSettingsResult {
  if (!Number.isFinite(input.leaseSeconds) || input.leaseSeconds < 1) {
    return invalid("leaseSeconds must be a number of at least 1");
  }
  if (
    !Number.isInteger(input.batchSize) ||
    input.batchSize < 1 ||
    input.batchSize > MAX_BATCH_SIZE
  ) {
    return invalid(`batchSize must be a whole number from 1 to ${String(MAX_BATCH_SIZE)}`);
  }
  return { ok: true, value: { leaseSeconds: input.leaseSeconds, batchSize: input.batchSize } };
}

export function parseOutboxPolicy(input: OutboxPolicy): PolicyResult {
  if (!Number.isInteger(input.retryLimit) || input.retryLimit < 0) {
    return invalid("retryLimit must be a whole number of at least 0");
  }
  // The delay rules live in backoff.ts. Asking for the first window checks them all.
  const first = retryDelayWindow(toRetryPolicy(input), 1);
  if (!first.ok) return invalid(first.error.reason);

  const claim = parseClaimSettings(input);
  if (!claim.ok) return claim;
  return { ok: true, value: input };
}

function toRetryPolicy(policy: OutboxPolicy): RetryPolicy {
  return {
    retryDelay: policy.retryDelay,
    retryBackoff: policy.retryBackoff,
    ...(policy.retryDelayMax === undefined ? {} : { retryDelayMax: policy.retryDelayMax }),
  };
}

export type FailureDecision =
  { readonly kind: "retry"; readonly delaySeconds: number } | { readonly kind: "dead" };

export type DecisionResult =
  | { readonly ok: true; readonly decision: FailureDecision }
  | { readonly ok: false; readonly error: BackoffError };

/**
 * What to do with a row whose attempt number `attempts` (1 for the first) just failed.
 * `random` is in [0, 1) and picks the point inside the backoff window.
 */
export function decideAfterFailure(
  policy: OutboxPolicy,
  attempts: number,
  random: number,
): DecisionResult {
  if (!Number.isInteger(attempts) || attempts < 1) {
    return {
      ok: false,
      error: { kind: "invalid_policy", reason: "attempts must be a whole number of at least 1" },
    };
  }
  if (!Number.isFinite(random) || random < 0 || random >= 1) {
    return {
      ok: false,
      error: { kind: "invalid_policy", reason: "random must be a number from 0 up to but below 1" },
    };
  }
  if (attempts > policy.retryLimit) return { ok: true, decision: { kind: "dead" } };

  // Attempt n failing means retry number n is next.
  const window = retryDelayWindow(toRetryPolicy(policy), attempts);
  if (!window.ok) return window;
  const { minSeconds, maxSeconds } = window.window;
  return {
    ok: true,
    decision: { kind: "retry", delaySeconds: minSeconds + (maxSeconds - minSeconds) * random },
  };
}

/**
 * The text stored in `last_error`. The message only: a stack trace can carry file paths and, with a
 * careless handler, data. pg-boss keeps the whole error in the dead-letter copy (2B, finding 8).
 */
export function describeFailure(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const text = raw.trim() === "" ? "unknown error" : raw.trim();
  return text.length <= MAX_ERROR_LENGTH ? text : `${text.slice(0, MAX_ERROR_LENGTH - 1)}…`;
}
