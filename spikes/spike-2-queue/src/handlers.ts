// Spike 2B (T0b.10): the job handler under test, and the idempotent business effect it applies.
//
// Design (ARCHITECTURE.md 3.7, "Design consequence"): delivery is at-least-once, so a handler does
// its work in its own short database write guarded by an idempotency key, and lets pg-boss mark the
// job complete afterwards. A crash between the two causes a retry, and the retry is a no-op.
//
// The effect here is one row in `spike_effect`, keyed by the BUSINESS reference (`order:<ref>`), not
// by the job id. That is deliberate: two different jobs for the same event (a duplicate enqueue that
// got past the dedupe) must still produce one effect.
import type { Job } from "pg-boss";
import type { PrismaClient } from "./db.js";

export interface OrderPayload {
  readonly ref: string;
}

export type PayloadResult =
  | { readonly ok: true; readonly value: OrderPayload }
  | { readonly ok: false; readonly reason: string };

/** Job data comes out of the database, so it is checked like any other external input. */
export function parseOrderPayload(data: unknown): PayloadResult {
  if (typeof data !== "object" || data === null) {
    return { ok: false, reason: "the job payload is not an object" };
  }
  const ref = (data as Record<string, unknown>)["ref"];
  if (typeof ref !== "string" || ref.trim() === "") {
    return { ok: false, reason: "the job payload has no ref" };
  }
  return { ok: true, value: { ref } };
}

export function effectKey(ref: string): string {
  return `order:${ref}`;
}

/**
 * Applies the effect for `ref` unless it was already applied. One INSERT ... ON CONFLICT DO NOTHING
 * is atomic by itself, so no wider transaction is needed. Returns true only for the call that
 * actually wrote the row.
 */
export async function applyEffectOnce(prisma: PrismaClient, ref: string): Promise<boolean> {
  const written = await prisma.$executeRaw`
    INSERT INTO spike_effect (idempotency_key, ref)
    VALUES (${effectKey(ref)}, ${ref})
    ON CONFLICT (idempotency_key) DO NOTHING`;
  return written === 1;
}

/** A committed write that is NOT the effect: what a worker leaves behind when it dies mid-job. */
export async function writePartial(prisma: PrismaClient, ref: string): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO spike_partial (ref) VALUES (${ref}) ON CONFLICT (ref) DO NOTHING`;
}

export interface AttemptInfo {
  readonly jobId: string;
  readonly ref: string;
  /** 0 on the first attempt, 1 on the first retry, and so on. */
  readonly retryCount: number;
  /** Date.now() when the handler started. */
  readonly at: number;
}

export interface HandlerHooks {
  /** Called first, on every attempt. */
  readonly onAttempt?: (info: AttemptInfo) => void;
  /** Throw here to fail an attempt BEFORE the effect is applied. */
  readonly beforeEffect?: (info: AttemptInfo) => Promise<void> | void;
  /** Throw here to fail an attempt AFTER the effect is applied (the at-least-once case). */
  readonly afterEffect?: (
    info: AttemptInfo & { readonly applied: boolean },
  ) => Promise<void> | void;
}

export type OrderHandler = (jobs: Job<unknown>[]) => Promise<void>;

export function createOrderHandler(prisma: PrismaClient, hooks: HandlerHooks = {}): OrderHandler {
  return async (jobs) => {
    for (const job of jobs) {
      const payload = parseOrderPayload(job.data);
      if (!payload.ok) throw new Error(payload.reason);

      const info: AttemptInfo = {
        jobId: job.id,
        ref: payload.value.ref,
        retryCount: job.retryCount,
        at: Date.now(),
      };
      hooks.onAttempt?.(info);
      await hooks.beforeEffect?.(info);
      const applied = await applyEffectOnce(prisma, info.ref);
      await hooks.afterEffect?.({ ...info, applied });
    }
  };
}
