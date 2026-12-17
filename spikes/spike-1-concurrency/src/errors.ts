// Turns anything thrown inside an attempt into one of a few kinds the runner can branch on, and
// says which kinds are worth a retry. Never throws, whatever it is given.
//
// Where the signals live (same reading as packages/db/src/database-env.ts): Prisma 7 with the pg
// adapter keeps the Postgres code in meta.driverAdapterError.cause.originalCode, under a Prisma
// code that depends on how the query was written. Observed on 7.10.1: a deadlock and a unique
// violation from a raw query are both P2010 (40P01, 23505); a unique violation from a model query
// is P2002 (23505). P2034 (write conflict), P2028 (transaction closed or timed out) and P2024
// (pool timeout) are taken from Prisma's documentation and not provoked here. test/spike-1.db.test.ts
// provokes a real deadlock and both unique violations and asserts this file classifies them, so a
// Prisma upgrade that moves the fields fails a test.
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

const DEADLOCK = new Set(["40P01"]);
const SERIALIZATION = new Set(["40001", "P2034"]);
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
