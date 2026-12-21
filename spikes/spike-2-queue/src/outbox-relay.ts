// Spike 2D (T0b.12): everything that happens to an outbox row after it was inserted. This is the
// code pg-boss would have been: it is what "the outbox leaves to you" means, and src/loc-manifest.ts
// counts it.
//
// Shape of one job's life:
//   claim     one UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED). It is short: the row lock
//             lasts one statement, not the handler, so no transaction stays open while a handler runs.
//             Instead the claim sets `locked_until` (a lease) and counts an attempt.
//   run       the handler, outside any transaction.
//   complete  one UPDATE, guarded by the attempt number, so a worker that lost its lease cannot
//   / fail    overwrite the state of a newer attempt.
//   reap      a lease that ran out (the worker died or hung) goes back to pending, or to dead when it
//             was the last allowed attempt. Any worker runs this on every tick.
import type { PrismaClient } from "./db.js";
import {
  decideAfterFailure,
  describeFailure,
  parseClaimSettings,
  parseOutboxPolicy,
  parseTopic,
  type ClaimSettings,
  type OutboxPolicy,
  type PolicyError,
  type TopicError,
} from "./outbox-policy.js";
import { isUuid } from "./validate.js";

export interface ClaimedRow {
  readonly id: string;
  readonly topic: string;
  readonly payload: unknown;
  /** 1 on the first attempt. */
  readonly attempts: number;
}

export type DatabaseError = { readonly kind: "database_error"; readonly message: string };
export type RelayError = TopicError | PolicyError | DatabaseError;

function databaseError(error: unknown): { readonly ok: false; readonly error: DatabaseError } {
  const message = error instanceof Error ? error.message : String(error);
  return { ok: false, error: { kind: "database_error", message } };
}

// ---------------------------------------------------------------------------------------------
// claim
// ---------------------------------------------------------------------------------------------

export type ClaimResult =
  | { readonly ok: true; readonly rows: readonly ClaimedRow[] }
  | { readonly ok: false; readonly error: RelayError };

export async function claimBatch(
  prisma: PrismaClient,
  topicInput: string,
  settingsInput: ClaimSettings,
): Promise<ClaimResult> {
  const topic = parseTopic(topicInput);
  if (!topic.ok) return topic;
  const settings = parseClaimSettings(settingsInput);
  if (!settings.ok) return settings;

  try {
    const rows = await prisma.$queryRaw<ClaimedRow[]>`
      UPDATE spike_outbox AS o
      SET state = 'claimed',
          attempts = o.attempts + 1,
          locked_until = now() + make_interval(secs => ${settings.value.leaseSeconds}::double precision)
      WHERE o.id IN (
        SELECT id FROM spike_outbox
        WHERE topic = ${topic.value} AND state = 'pending' AND run_after <= now()
        ORDER BY run_after, id
        LIMIT ${settings.value.batchSize}::int
        FOR UPDATE SKIP LOCKED)
      RETURNING o.id::text AS id, o.topic, o.payload, o.attempts`;
    return { ok: true, rows };
  } catch (error) {
    return databaseError(error);
  }
}

// ---------------------------------------------------------------------------------------------
// complete, fail, reap
// ---------------------------------------------------------------------------------------------

/** The claim this worker holds. `attempts` is what proves it is still the current one. */
export interface ClaimRef {
  readonly id: string;
  readonly attempts: number;
}

export type FinishResult =
  | { readonly ok: true }
  /** Another worker holds a newer claim, or the row was reaped. The caller's work stands as it is. */
  | { readonly ok: false; readonly error: { readonly kind: "lease_lost" } | DatabaseError };

export async function completeRow(prisma: PrismaClient, claim: ClaimRef): Promise<FinishResult> {
  try {
    const changed = await prisma.$executeRaw`
      UPDATE spike_outbox
      SET state = 'done', locked_until = NULL, finished_at = now(), last_error = NULL
      WHERE id = ${claim.id}::uuid AND state = 'claimed' AND attempts = ${claim.attempts}::int`;
    return changed === 1 ? { ok: true } : { ok: false, error: { kind: "lease_lost" } };
  } catch (error) {
    return databaseError(error);
  }
}

export type FailResult =
  | { readonly ok: true; readonly outcome: "retry" | "dead"; readonly delaySeconds: number }
  | { readonly ok: false; readonly error: { readonly kind: "lease_lost" } | RelayError };

export async function failRow(
  prisma: PrismaClient,
  claim: ClaimRef,
  policy: OutboxPolicy,
  cause: unknown,
  random: number = Math.random(),
): Promise<FailResult> {
  const decided = decideAfterFailure(policy, claim.attempts, random);
  if (!decided.ok) return { ok: false, error: decided.error };
  const message = describeFailure(cause);

  try {
    const { decision } = decided;
    const changed =
      decision.kind === "retry"
        ? await prisma.$executeRaw`
            UPDATE spike_outbox
            SET state = 'pending', locked_until = NULL, last_error = ${message},
                run_after = now() + make_interval(secs => ${decision.delaySeconds}::double precision)
            WHERE id = ${claim.id}::uuid AND state = 'claimed' AND attempts = ${claim.attempts}::int`
        : await prisma.$executeRaw`
            UPDATE spike_outbox
            SET state = 'dead', locked_until = NULL, last_error = ${message}, finished_at = now()
            WHERE id = ${claim.id}::uuid AND state = 'claimed' AND attempts = ${claim.attempts}::int`;
    if (changed !== 1) return { ok: false, error: { kind: "lease_lost" } };
    return {
      ok: true,
      outcome: decision.kind,
      delaySeconds: decision.kind === "retry" ? decision.delaySeconds : 0,
    };
  } catch (error) {
    return databaseError(error);
  }
}

export type ReapResult =
  | { readonly ok: true; readonly returned: number; readonly dead: number }
  | { readonly ok: false; readonly error: RelayError };

/**
 * Takes back every claim whose lease ran out. The attempt it was spent on counts, so a row that
 * crashes on its last allowed attempt becomes dead instead of being claimed again without end.
 * Unlike pg-boss, the row is runnable at once: the retry delay is not applied to an expired lease.
 */
export async function reapExpired(
  prisma: PrismaClient,
  topicInput: string,
  retryLimit: number,
): Promise<ReapResult> {
  const topic = parseTopic(topicInput);
  if (!topic.ok) return topic;
  if (!Number.isInteger(retryLimit) || retryLimit < 0) {
    return {
      ok: false,
      error: { kind: "invalid_policy", reason: "retryLimit must be a whole number of at least 0" },
    };
  }
  try {
    const rows = await prisma.$queryRaw<{ state: string }[]>`
      UPDATE spike_outbox
      SET state = CASE WHEN attempts <= ${retryLimit}::int THEN 'pending' ELSE 'dead' END,
          run_after = now(),
          locked_until = NULL,
          last_error = 'lease expired',
          finished_at = CASE WHEN attempts <= ${retryLimit}::int THEN NULL ELSE now() END
      WHERE topic = ${topic.value} AND state = 'claimed' AND locked_until < now()
      RETURNING state`;
    const dead = rows.filter((row) => row.state === "dead").length;
    return { ok: true, returned: rows.length - dead, dead };
  } catch (error) {
    return databaseError(error);
  }
}

// ---------------------------------------------------------------------------------------------
// manual requeue of a dead row
// ---------------------------------------------------------------------------------------------

export interface OutboxRequeueParams {
  readonly topic: string;
  readonly id: string;
}

export type OutboxRequeueError =
  | { readonly kind: "invalid_id" }
  | TopicError
  | { readonly kind: "not_found" }
  | { readonly kind: "wrong_topic"; readonly found: string }
  /** Pending, claimed or done rows cannot be requeued. Also what a lost race looks like. */
  | { readonly kind: "wrong_state"; readonly state: string }
  | DatabaseError;

export type OutboxRequeueResult =
  { readonly ok: true } | { readonly ok: false; readonly error: OutboxRequeueError };

/** One guarded UPDATE does the whole job. pg-boss needed a send and a cancel in one transaction. */
export async function requeueDead(
  prisma: PrismaClient,
  params: OutboxRequeueParams,
): Promise<OutboxRequeueResult> {
  if (!isUuid(params.id)) return { ok: false, error: { kind: "invalid_id" } };
  const topic = parseTopic(params.topic);
  if (!topic.ok) return topic;

  try {
    const found = await prisma.$queryRaw<{ topic: string; state: string }[]>`
      SELECT topic, state FROM spike_outbox WHERE id = ${params.id}::uuid`;
    const row = found[0];
    if (row === undefined) return { ok: false, error: { kind: "not_found" } };
    if (row.topic !== topic.value) {
      return { ok: false, error: { kind: "wrong_topic", found: row.topic } };
    }
    if (row.state !== "dead")
      return { ok: false, error: { kind: "wrong_state", state: row.state } };

    const changed = await prisma.$executeRaw`
      UPDATE spike_outbox
      SET state = 'pending', attempts = 0, run_after = now(), locked_until = NULL,
          last_error = NULL, finished_at = NULL
      WHERE id = ${params.id}::uuid AND state = 'dead'`;
    // 0 rows: someone else requeued it between the read and the update.
    return changed === 1
      ? { ok: true }
      : { ok: false, error: { kind: "wrong_state", state: "changed_concurrently" } };
  } catch (error) {
    return databaseError(error);
  }
}

// ---------------------------------------------------------------------------------------------
// the worker loop
// ---------------------------------------------------------------------------------------------

export type OutboxHandler = (row: ClaimedRow) => Promise<void>;

export type OutboxEvent =
  | {
      readonly kind: "claimed";
      readonly id: string;
      readonly attempts: number;
      readonly at: number;
    }
  | { readonly kind: "done"; readonly id: string; readonly attempts: number; readonly at: number }
  | {
      readonly kind: "retry";
      readonly id: string;
      readonly attempts: number;
      readonly delaySeconds: number;
      readonly at: number;
    }
  | { readonly kind: "dead"; readonly id: string; readonly attempts: number; readonly at: number }
  | {
      readonly kind: "lease_lost";
      readonly id: string;
      readonly attempts: number;
      readonly at: number;
    };

export interface OutboxWorkerOptions {
  readonly topic: string;
  readonly policy: OutboxPolicy;
  readonly handler: OutboxHandler;
  /** Wait between ticks that found less than a full batch. */
  readonly pollIntervalMs: number;
  readonly onEvent?: (event: OutboxEvent) => void;
}

export interface OutboxWorker {
  /** Every failure of the loop's own database calls. A test asserts this stays empty. */
  readonly errors: RelayError[];
  /** Stops polling and waits for the row in hand. */
  stop: () => Promise<void>;
}

export type StartWorkerResult =
  | { readonly ok: true; readonly worker: OutboxWorker }
  | { readonly ok: false; readonly error: RelayError };

export function startOutboxWorker(
  prisma: PrismaClient,
  options: OutboxWorkerOptions,
): StartWorkerResult {
  const topic = parseTopic(options.topic);
  if (!topic.ok) return topic;
  const policy = parseOutboxPolicy(options.policy);
  if (!policy.ok) return policy;
  if (!Number.isFinite(options.pollIntervalMs) || options.pollIntervalMs < 10) {
    return {
      ok: false,
      error: { kind: "invalid_policy", reason: "pollIntervalMs must be a number of at least 10" },
    };
  }

  const errors: RelayError[] = [];
  let stopping = false;
  let wakeUp: (() => void) | undefined;
  const pause = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      wakeUp = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  const emit = (event: OutboxEvent): void => options.onEvent?.(event);

  const runRow = async (row: ClaimedRow): Promise<void> => {
    const claim: ClaimRef = { id: row.id, attempts: row.attempts };
    emit({ kind: "claimed", ...claim, at: Date.now() });
    try {
      await options.handler(row);
    } catch (cause) {
      const failed = await failRow(prisma, claim, policy.value, cause);
      if (failed.ok) {
        emit(
          failed.outcome === "retry"
            ? { kind: "retry", ...claim, delaySeconds: failed.delaySeconds, at: Date.now() }
            : { kind: "dead", ...claim, at: Date.now() },
        );
      } else if (failed.error.kind === "lease_lost") {
        emit({ kind: "lease_lost", ...claim, at: Date.now() });
      } else errors.push(failed.error);
      return;
    }
    const finished = await completeRow(prisma, claim);
    if (finished.ok) emit({ kind: "done", ...claim, at: Date.now() });
    else if (finished.error.kind === "lease_lost") {
      emit({ kind: "lease_lost", ...claim, at: Date.now() });
    } else errors.push(finished.error);
  };

  /** One pass. Returns true when the batch was full, which means there is probably more waiting. */
  const tick = async (): Promise<boolean> => {
    const reaped = await reapExpired(prisma, topic.value, policy.value.retryLimit);
    if (!reaped.ok) errors.push(reaped.error);
    const claimed = await claimBatch(prisma, topic.value, policy.value);
    if (!claimed.ok) {
      errors.push(claimed.error);
      return false;
    }
    for (const row of claimed.rows) await runRow(row);
    return claimed.rows.length >= policy.value.batchSize;
  };

  const loop = (async () => {
    while (!stopping) {
      let more = false;
      try {
        more = await tick();
      } catch (cause) {
        // A bug or a throwing hook must not end the polling silently. Record it and keep going.
        errors.push(databaseError(cause).error);
      }
      if (!more && !stopping) await pause(options.pollIntervalMs);
    }
  })();

  return {
    ok: true,
    worker: {
      errors,
      stop: async () => {
        stopping = true;
        wakeUp?.();
        await loop;
      },
    },
  };
}
