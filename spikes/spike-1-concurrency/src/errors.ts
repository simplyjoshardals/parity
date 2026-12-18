// Turns anything thrown inside an attempt into one of a few kinds the runner can branch on, and
// says which kinds are worth a retry. Never throws, whatever it is given.
//
// Where the signals live (same reading as packages/db/src/database-env.ts): Prisma 7 with the pg
// adapter keeps the Postgres code in meta.driverAdapterError.cause.originalCode, under a Prisma
// code that depends on how the query was written. Observed on 7.10.1: a deadlock and a unique
// violation from a raw query are both P2010 (40P01, 23505); a unique violation from a model query
// is P2002 (23505). P2034 (write conflict), P2028 (transaction closed or timed out) and P2024
// (pool timeout) are taken from Prisma's documentation; P2028 was provoked in T0b.8 (a real
// timeout), P2034 and 40001 too (a real SSI abort).
//
// T0b.8 found a second shape: a serialization failure raised at COMMIT (SERIALIZABLE, the usual
// place SSI aborts) is not a PrismaClientKnownRequestError. It is a bare DriverAdapterError with
// no `code` and no `meta`, whose `cause` is { originalCode: "40001", kind: "TransactionWriteConflict" }.
// The walk below reads originalCode and kind off every object it visits, so that shape is found as
// the `cause` of the outer error. Without that, strategy 3 failed every commit-time conflict as
// `unknown` instead of retrying it. test/spike-1.db.test.ts provokes a real deadlock, both unique
// violations and both serialization shapes and asserts this file classifies them, so a Prisma
// upgrade that moves the fields fails a test.
import type { AttemptErrorKind } from "./types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Every string that might name the failure, from the error and its causes. */
export function signalsOf(error: unknown): string[] {
  const signals: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 5 && isRecord(current) && !seen.has(current); depth += 1) {
    seen.add(current);
    const meta = current["meta"];
    const adapterError = isRecord(meta) ? meta["driverAdapterError"] : undefined;
    const cause = isRecord(adapterError) ? adapterError["cause"] : undefined;
    const candidates = [
      current["code"],
      // An object that is itself the adapter's cause (see the note at the top of the file).
      current["originalCode"],
      isRecord(meta) ? meta["code"] : undefined,
      isRecord(cause) ? cause["kind"] : undefined,
      isRecord(cause) ? cause["originalCode"] : undefined,
      isRecord(cause) ? cause["code"] : undefined,
    ];
    for (const candidate of candidates) if (typeof candidate === "string") signals.push(candidate);
    current = current["cause"];
  }
  return signals;
}

/**
 * What strategy 2 throws when its compare-and-swap finds a record changed since it was read. It is
 * classified as `serialization_failure`: both mean "someone else committed first, a retry can see
 * their result", so the same retry path serves both. The strategy name tells them apart in a report.
 */
export const OPTIMISTIC_CONFLICT_CODE = "SPIKE_OPTIMISTIC_CONFLICT";
export class OptimisticConflictError extends Error {
  readonly code = OPTIMISTIC_CONFLICT_CODE;
  constructor() {
    super("a record changed between the read and the update (version mismatch)");
    this.name = "OptimisticConflictError";
  }
}

const DEADLOCK = new Set(["40P01"]);
const SERIALIZATION = new Set(["40001", "P2034", OPTIMISTIC_CONFLICT_CODE]);
const UNIQUE = new Set(["23505", "P2002"]);
const TRANSACTION_TIMEOUT = new Set(["P2028"]);
const POOL_TIMEOUT = new Set(["P2024"]);

export function classifyAttemptError(error: unknown): AttemptErrorKind {
  const signals = signalsOf(error);
  const has = (codes: ReadonlySet<string>): boolean => signals.some((s) => codes.has(s));
  // Order matters: a precise Postgres code wins over Prisma's catch-all P2034.
  if (has(DEADLOCK)) return "deadlock";
  if (has(UNIQUE)) return "unique_violation";
  if (has(SERIALIZATION)) return "serialization_failure";
  if (has(TRANSACTION_TIMEOUT)) return "transaction_timeout";
  if (has(POOL_TIMEOUT)) return "pool_timeout";
  return "unknown";
}

/** Only these are retried: the database rolled the attempt back and a second try can succeed. */
export function isRetryable(kind: AttemptErrorKind): kind is "deadlock" | "serialization_failure" {
  return kind === "deadlock" || kind === "serialization_failure";
}

/** Masks the password in any scheme://user:password@ found inside free text. */
export function redactSecrets(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+):[^\s@/]*@/gi, "$1:***@");
}

/** One line, no credentials: safe to print. */
export function describeError(error: unknown): string {
  const text =
    error instanceof Error ? error.message : typeof error === "string" ? error : "no message";
  return redactSecrets(text.replace(/\s+/g, " ").trim()).slice(0, 300);
}
