// Runs one operation and retries it when the database rolled it back for a reason a second try can
// fix (a deadlock victim, a serialization failure). Everything else is returned, not thrown, so the
// caller counts it. Sleep and randomness are injected so the tests need no real waiting.
import { classifyAttemptError, isRetryable } from "./errors.js";
import type { AttemptErrorKind } from "./types.js";

export type RetryPolicy = {
  /** Retries after the first try. 0 means never retry. */
  readonly maxRetries: number;
  readonly baseDelayMs: number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly random: () => number;
};

export type RetryResult<T> =
  | { readonly ok: true; readonly value: T; readonly retries: readonly AttemptErrorKind[] }
  | {
      readonly ok: false;
      readonly kind: AttemptErrorKind;
      readonly error: unknown;
      /** The kinds that were retried before this final failure, in order. */
      readonly retries: readonly AttemptErrorKind[];
    };

export const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export async function runWithRetry<T>(
  operation: () => Promise<T>,
  policy: RetryPolicy,
): Promise<RetryResult<T>> {
  const retries: AttemptErrorKind[] = [];
  for (;;) {
    try {
      return { ok: true, value: await operation(), retries };
    } catch (error) {
      const kind = classifyAttemptError(error);
      if (!isRetryable(kind) || retries.length >= policy.maxRetries) {
        return { ok: false, kind, error, retries };
      }
      retries.push(kind);
      // Exponential back-off with jitter, so two deadlock victims do not collide again in step.
      const delay = policy.baseDelayMs * 2 ** (retries.length - 1) * (0.5 + policy.random());
      await policy.sleep(delay);
    }
  }
}
