// Spike 2 (T0b.9): the unit under test. One Prisma interactive transaction writes the business row
// AND enqueues the job through pg-boss's per-call `db` option, so both commit or neither does.
import type { PgBoss } from "pg-boss";
import { fromPrisma } from "pg-boss";
import { Prisma, type PrismaClient } from "./db.js";
import { QUEUE_NAME } from "./queue.js";
import { parseDedupe, type Dedupe, type DedupeError } from "./validate.js";

export interface OrderJobPayload {
  readonly ref: string;
}

export type EnqueueError =
  /** The business row already exists (unique `ref`). Nothing was written. */
  | { readonly kind: "duplicate_ref" }
  /** pg-boss threw while sending. The business row was rolled back with it. */
  | { readonly kind: "enqueue_failed"; readonly message: string }
  /** pg-boss answered without a job id and no dedupe was asked for. The row was rolled back. */
  | { readonly kind: "no_job_created" }
  /**
   * A dedupe was asked for and pg-boss answered without a job id, which is how it refuses a second
   * job for the same key. The row was rolled back, so "a row exists only with its job" still holds.
   * A caller handling a replayed event can treat this as "already queued". pg-boss does not say WHY
   * it returned null, so the reason is inferred from the dedupe option.
   */
  | { readonly kind: "duplicate_job" }
  /** The dedupe option was malformed. Nothing was written. */
  | DedupeError
  /** Anything else that aborted the transaction (including a throwing `afterSend` hook). */
  | { readonly kind: "transaction_failed"; readonly message: string };

export type EnqueueResult =
  | { readonly ok: true; readonly orderId: string; readonly jobId: string }
  | { readonly ok: false; readonly error: EnqueueError };

export interface EnqueueOptions {
  /** Defaults to QUEUE_NAME. */
  readonly queue?: string;
  /**
   * Runs inside the transaction right after a successful send, with the new job id. The tests use
   * it to throw (rollback), and to look at the database from outside while the transaction is open.
   */
  readonly afterSend?: (jobId: string) => Promise<void> | void;
  /** Ask pg-boss to refuse a second job for the same key (T0b.10). See `Dedupe`. */
  readonly dedupe?: Dedupe;
}

class EnqueueFailure extends Error {
  constructor(readonly detail: EnqueueError) {
    super(detail.kind);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function classify(error: unknown): EnqueueError {
  if (error instanceof EnqueueFailure) return error.detail;
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    return { kind: "duplicate_ref" };
  }
  return { kind: "transaction_failed", message: messageOf(error) };
}

export async function createOrderWithJob(
  prisma: PrismaClient,
  boss: PgBoss,
  payload: OrderJobPayload,
  options: EnqueueOptions = {},
): Promise<EnqueueResult> {
  const queue = options.queue ?? QUEUE_NAME;
  const dedupe = parseDedupe(options.dedupe);
  if (!dedupe.ok) return { ok: false, error: dedupe.error };
  const key = dedupe.value;

  try {
    return await prisma.$transaction(async (tx) => {
      const order = await tx.spike_order.create({ data: { ref: payload.ref } });

      let jobId: string | null;
      try {
        jobId = await boss.send(
          queue,
          { ...payload },
          {
            db: fromPrisma(tx),
            ...(key === undefined ? {} : { singletonKey: key.key }),
            ...(key?.windowSeconds === undefined ? {} : { singletonSeconds: key.windowSeconds }),
          },
        );
      } catch (error) {
        throw new EnqueueFailure({ kind: "enqueue_failed", message: messageOf(error) });
      }
      // A business write that was meant to have a job must not commit without one, so a null id
      // aborts the transaction like a throw does.
      if (jobId === null) {
        throw new EnqueueFailure(
          key === undefined ? { kind: "no_job_created" } : { kind: "duplicate_job" },
        );
      }

      await options.afterSend?.(jobId);
      return { ok: true as const, orderId: order.id, jobId };
    });
  } catch (error) {
    return { ok: false, error: classify(error) };
  }
}

/**
 * NEGATIVE CONTROL. The same transaction, but `send` is called WITHOUT the `db` option, so the job
 * is written on pg-boss's own connection and is not part of the transaction. If the transaction
 * then rolls back, the job stays: an orphan. It exists only so a test can show that the rollback
 * test above would notice a send that did not join the transaction. Never use it for real work.
 */
export async function createOrderWithUnenlistedJob(
  prisma: PrismaClient,
  boss: PgBoss,
  payload: OrderJobPayload,
  options: { readonly queue?: string; readonly rollbackAfterSend: boolean },
): Promise<{ readonly jobId: string | null }> {
  const queue = options.queue ?? QUEUE_NAME;
  let jobId: string | null = null;
  try {
    await prisma.$transaction(async (tx) => {
      await tx.spike_order.create({ data: { ref: payload.ref } });
      jobId = await boss.send(queue, { ...payload }); // no { db: fromPrisma(tx) }
      if (options.rollbackAfterSend) throw new Error("rollback requested");
    });
  } catch {
    // expected when rollbackAfterSend is true
  }
  return { jobId };
}
