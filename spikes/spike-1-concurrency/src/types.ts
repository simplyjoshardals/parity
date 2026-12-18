// Shared names and result shapes for Spike 1 (T0b.7). Types only, plus the two name lists that the
// CLI and the worker messages both validate against.

/** The three legs of docs/DATA_MODEL.md. A record may be in one active match per leg. */
export const LEGS = [
  "internal_to_provider",
  "payments_to_settlement",
  "settlement_to_bank",
] as const;
export type Leg = (typeof LEGS)[number];

/**
 * `candidate` is a real strategy under test (T0b.7 built the first, T0b.8 the other four). `control`
 * is a deliberately broken one. The number is the strategy's place in ARCHITECTURE.md section 9.
 */
export const STRATEGY_NAMES = [
  "for-update-ordered", // 1
  "optimistic-version", // 2
  "serializable-retry", // 3
  "index-only", // 4
  "advisory-lock", // 5
  "control-unordered-locks",
  "control-no-lock",
] as const;
export type StrategyName = (typeof STRATEGY_NAMES)[number];

export type AttemptErrorKind =
  | "deadlock"
  | "serialization_failure"
  | "unique_violation"
  | "transaction_timeout"
  | "pool_timeout"
  | "unknown";

/** What one attempt to match a set of records ended as. */
export type AttemptOutcome =
  | { readonly status: "matched"; readonly matchId: string }
  | { readonly status: "rejected"; readonly reason: "already_matched" | "record_not_found" };

/** Counters for one worker in one round. Plain numbers, so they cross the IPC channel as JSON. */
export type RoundStats = {
  readonly attempts: number;
  readonly matched: number;
  readonly alreadyMatched: number;
  readonly recordNotFound: number;
  /** Attempts that ended in an error, by kind (deadlocks that ran out of retries count here). */
  readonly failed: Readonly<Record<AttemptErrorKind, number>>;
  /** Retries performed after a retryable error, by kind. */
  readonly retries: { readonly deadlock: number; readonly serialization_failure: number };
  /** Wall time of each attempt, retries and back-off included, in milliseconds. */
  readonly latenciesMs: number[];
  /** First unclassified error message of the round (credentials removed), if there was one. */
  readonly unknownErrorSample: string | null;
};
