// Spike 2B (T0b.10): manual requeue of a dead-lettered job, the operation behind the audited retry
// on /ops/jobs (T11).
//
// Why not just `boss.retry(queue, id)` on the failed original? Because the dead-letter queue holds a
// COPY of the job, and `retry` does not touch it (shown by a test): after a retry the same event has
// two live jobs, one in the source queue and one waiting in the dead-letter queue. This helper
// requeues from the dead-letter copy instead, and does both steps in ONE Prisma transaction through
// `fromPrisma(tx)`: send a fresh job to the source queue, and cancel the dead-letter copy. Either
// both happen or neither does, and a second requeue of the same copy is refused.
import type { PgBoss } from "pg-boss";
import { fromPrisma } from "pg-boss";
import type { PrismaClient } from "./db.js";
import { isUuid } from "./validate.js";

export interface RequeueParams {
  readonly deadLetterQueue: string;
  /** The queue the job originally failed on. Checked against what pg-boss recorded. */
  readonly sourceQueue: string;
  readonly deadJobId: string;
}

export type RequeueError =
  | { readonly kind: "invalid_id" }
  | { readonly kind: "not_found" }
  /** The job exists in that queue but was never dead-lettered from anywhere. */
  | { readonly kind: "not_dead_letter" }
  | { readonly kind: "wrong_source"; readonly found: string }
  /** Already requeued (cancelled), running, or finished. Only a waiting copy can be requeued. */
  | { readonly kind: "wrong_state"; readonly state: string }
  /** The transaction was rolled back: nothing was sent and the copy is untouched. */
  | { readonly kind: "requeue_failed"; readonly message: string };

export type RequeueResult =
  | { readonly ok: true; readonly newJobId: string }
  | { readonly ok: false; readonly error: RequeueError };

class RequeueAbort extends Error {
  constructor(readonly detail: RequeueError) {
    super(detail.kind);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function requeueDeadLetter(
  prisma: PrismaClient,
  boss: PgBoss,
  params: RequeueParams,
): Promise<RequeueResult> {
  if (!isUuid(params.deadJobId)) return { ok: false, error: { kind: "invalid_id" } };

  const dead = await boss.getJobById<object>(params.deadLetterQueue, params.deadJobId);
  if (dead === null) return { ok: false, error: { kind: "not_found" } };
  if (dead.sourceName === null) return { ok: false, error: { kind: "not_dead_letter" } };
  if (dead.sourceName !== params.sourceQueue) {
    return { ok: false, error: { kind: "wrong_source", found: dead.sourceName } };
  }
  if (dead.state !== "created" && dead.state !== "retry") {
    return { ok: false, error: { kind: "wrong_state", state: dead.state } };
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const db = fromPrisma(tx);
      const newJobId = await boss.send(params.sourceQueue, dead.data, { db });
      if (newJobId === null)
        throw new RequeueAbort({ kind: "requeue_failed", message: "send returned no job id" });

      // If another requeue got here first, this cancels nothing. Then the send above is rolled back.
      const cancelled = await boss.cancel(params.deadLetterQueue, params.deadJobId, { db });
      if (cancelled.affected !== 1) {
        throw new RequeueAbort({
          kind: "requeue_failed",
          message: "the dead-letter copy was no longer waiting",
        });
      }
      return { ok: true as const, newJobId };
    });
  } catch (error) {
    if (error instanceof RequeueAbort) return { ok: false, error: error.detail };
    return { ok: false, error: { kind: "requeue_failed", message: messageOf(error) } };
  }
}
