// Spike 2B (T0b.10): pure input checks shared by the enqueue helper and the requeue helper. Nothing
// here touches a database or pg-boss, so these run in plain `pnpm test`. Each check returns a typed
// result instead of throwing, so a caller can tell the cases apart.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/**
 * How a producer asks pg-boss to refuse a second job for the same business event.
 *
 * `key` becomes pg-boss's `singletonKey`. On its own it does NOT dedupe on a standard queue (found
 * in T0b.10: both sends returned a job id), so `windowSeconds` turns it into a throttle: one job
 * per key per fixed time slot. Without a window the queue's own policy decides (see RESULT.md).
 */
export interface Dedupe {
  readonly key: string;
  readonly windowSeconds?: number;
}

export type DedupeError = { readonly kind: "invalid_dedupe"; readonly reason: string };

export type DedupeResult =
  | { readonly ok: true; readonly value: Dedupe | undefined }
  | { readonly ok: false; readonly error: DedupeError };

export const MAX_DEDUPE_KEY_LENGTH = 200;

export function parseDedupe(input: Dedupe | undefined): DedupeResult {
  if (input === undefined) return { ok: true, value: undefined };
  const invalid = (reason: string): DedupeResult => ({
    ok: false,
    error: { kind: "invalid_dedupe", reason },
  });

  if (input.key.trim() === "") return invalid("the key must not be empty");
  if (input.key.length > MAX_DEDUPE_KEY_LENGTH) {
    return invalid(`the key must be at most ${String(MAX_DEDUPE_KEY_LENGTH)} characters`);
  }
  const window = input.windowSeconds;
  if (window !== undefined && (!Number.isInteger(window) || window < 1)) {
    return invalid("windowSeconds must be a whole number of at least 1");
  }
  return { ok: true, value: window === undefined ? { key: input.key } : input };
}
