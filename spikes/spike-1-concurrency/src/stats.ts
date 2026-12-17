// Turns the per-round counters into one summary per worker count. Pure arithmetic, no I/O.
import type { AttemptErrorKind, RoundStats } from "./types.js";

export const ERROR_KINDS: readonly AttemptErrorKind[] = [
  "deadlock",
  "serialization_failure",
  "unique_violation",
  "transaction_timeout",
  "pool_timeout",
  "unknown",
];

export function emptyFailed(): Record<AttemptErrorKind, number> {
  return {
    deadlock: 0,
    serialization_failure: 0,
    unique_violation: 0,
    transaction_timeout: 0,
    pool_timeout: 0,
    unknown: 0,
  };
}

/** Nearest-rank percentile of an UNSORTED list. Returns 0 for an empty list. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return sorted[rank - 1] ?? 0;
}

/** What the database said after one round, read by src/audit.ts. */
export type RoundAudit = {
  /** (record, leg) pairs with more than one active match item. The thing that must stay at 0. */
  readonly doubleMatched: number;
  readonly matches: number;
  readonly activeItems: number;
  /** Matches with no items: a half-committed attempt. */
  readonly emptyMatches: number;
};

export type RoundResult = {
  readonly workers: readonly RoundStats[];
  readonly audit: RoundAudit;
  /** Wall time from "go" to the last worker answering, measured by the harness. */
  readonly elapsedMs: number;
};

export type RunSummary = {
  readonly strategy: string;
  readonly workers: number;
  readonly indexOn: boolean;
  readonly rounds: number;
  readonly attempts: number;
  readonly matched: number;
  readonly alreadyMatched: number;
  readonly recordNotFound: number;
  readonly failed: Readonly<Record<AttemptErrorKind, number>>;
  readonly retriesDeadlock: number;
  readonly retriesSerialization: number;
  readonly doubleMatched: number;
  readonly emptyMatches: number;
  /** Workers' count of matched attempts minus matches in the database, summed over rounds. */
  readonly accountingGap: number;
  readonly elapsedMs: number;
  readonly attemptsPerSecond: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly unknownErrorSample: string | null;
};

export function summarizeRun(input: {
  readonly strategy: string;
  readonly workers: number;
  readonly indexOn: boolean;
  readonly rounds: readonly RoundResult[];
}): RunSummary {
  const failed = emptyFailed();
  let attempts = 0;
  let matched = 0;
  let alreadyMatched = 0;
  let recordNotFound = 0;
  let retriesDeadlock = 0;
  let retriesSerialization = 0;
  let doubleMatched = 0;
  let emptyMatches = 0;
  let accountingGap = 0;
  let elapsedMs = 0;
  let unknownErrorSample: string | null = null;
  const latencies: number[] = [];

  for (const round of input.rounds) {
    let roundMatched = 0;
    for (const worker of round.workers) {
      attempts += worker.attempts;
      roundMatched += worker.matched;
      alreadyMatched += worker.alreadyMatched;
      recordNotFound += worker.recordNotFound;
      retriesDeadlock += worker.retries.deadlock;
      retriesSerialization += worker.retries.serialization_failure;
      for (const kind of ERROR_KINDS) failed[kind] += worker.failed[kind];
      for (const latency of worker.latenciesMs) latencies.push(latency);
      unknownErrorSample ??= worker.unknownErrorSample;
    }
    matched += roundMatched;
    accountingGap += roundMatched - round.audit.matches;
    doubleMatched += round.audit.doubleMatched;
    emptyMatches += round.audit.emptyMatches;
    elapsedMs += round.elapsedMs;
  }

  return {
    strategy: input.strategy,
    workers: input.workers,
    indexOn: input.indexOn,
    rounds: input.rounds.length,
    attempts,
    matched,
    alreadyMatched,
    recordNotFound,
    failed,
    retriesDeadlock,
    retriesSerialization,
    doubleMatched,
    emptyMatches,
    accountingGap,
    elapsedMs,
    attemptsPerSecond: elapsedMs > 0 ? attempts / (elapsedMs / 1000) : 0,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    unknownErrorSample,
  };
}

/** Every attempt ended as exactly one of: matched, rejected, or failed. */
export function attemptsAccountedFor(summary: RunSummary): boolean {
  const failedTotal = ERROR_KINDS.reduce((sum, kind) => sum + summary.failed[kind], 0);
  return (
    summary.matched + summary.alreadyMatched + summary.recordNotFound + failedTotal ===
    summary.attempts
  );
}
