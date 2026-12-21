// Spike 2D (T0b.12): the outbox, the alternative to pg-boss's transactional enqueue.
//
// The idea: the "job" is an ordinary row in an ordinary table of OUR schema, written in the same
// Prisma transaction as the business row. There is no second system to join to the transaction, so
// "both commit or neither does" is plain Postgres. The price is that everything pg-boss does after
// the insert (claiming, expiry, retry, backoff, dead letter, requeue) is ours: src/outbox-relay.ts.
//
// The table is built here with raw SQL, like the other spike tables, and is not in schema.prisma.
import type { OrderJobPayload } from "./enqueue.js";
import { parseOrderPayload } from "./handlers.js";
import { Prisma, type PrismaClient } from "./db.js";
import { parseTopic } from "./outbox-policy.js";

export const OUTBOX_TOPIC = "spike2d-orders";

export const OUTBOX_STATES = ["pending", "claimed", "done", "dead"] as const;
export type OutboxState = (typeof OUTBOX_STATES)[number];

/**
 * pending: waiting (new, or waiting out a retry delay). claimed: leased to a worker until
 * `locked_until`. done: finished. dead: out of attempts, waits for a person (requeue).
 * `attempts` counts claims, so a crash during an attempt counts as an attempt.
 */
export const OUTBOX_DDL: readonly string[] = [
  "DROP TABLE IF EXISTS spike_outbox",
  `CREATE TABLE spike_outbox (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    topic        text NOT NULL,
    payload      jsonb NOT NULL,
    state        text NOT NULL DEFAULT 'pending'
                 CHECK (state IN ('pending', 'claimed', 'done', 'dead')),
    attempts     integer NOT NULL DEFAULT 0,
    run_after    timestamptz NOT NULL DEFAULT now(),
    locked_until timestamptz,
    last_error   text,
    created_at   timestamptz NOT NULL DEFAULT now(),
    finished_at  timestamptz
  )`,
  "CREATE INDEX spike_outbox_ready ON spike_outbox (topic, run_after) WHERE state = 'pending'",
  "CREATE INDEX spike_outbox_leased ON spike_outbox (locked_until) WHERE state = 'claimed'",
];

export async function prepareOutboxTable(prisma: PrismaClient): Promise<void> {
  // The statements are constants of this package, never input.
  for (const statement of OUTBOX_DDL) await prisma.$executeRawUnsafe(statement);
}

export async function clearOutbox(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe("TRUNCATE spike_outbox");
}

export type OutboxEnqueueError =
  /** The business row already exists (unique `ref`). Nothing was written. */
  | { readonly kind: "duplicate_ref" }
  | { readonly kind: "invalid_topic"; readonly reason: string }
  | { readonly kind: "invalid_payload"; readonly reason: string }
  /** Anything else that aborted the transaction (including a throwing `afterInsert` hook). */
  | { readonly kind: "transaction_failed"; readonly message: string };

export type OutboxEnqueueResult =
  | { readonly ok: true; readonly orderId: string; readonly outboxId: string }
  | { readonly ok: false; readonly error: OutboxEnqueueError };

export interface OutboxEnqueueOptions {
  /** Defaults to OUTBOX_TOPIC. */
  readonly topic?: string;
  /** Runs inside the transaction right after the outbox insert. Tests use it to throw. */
  readonly afterInsert?: (outboxId: string) => Promise<void> | void;
}

function classify(error: unknown): OutboxEnqueueError {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    return { kind: "duplicate_ref" };
  }
  return {
    kind: "transaction_failed",
    message: error instanceof Error ? error.message : String(error),
  };
}

export async function createOrderWithOutbox(
  prisma: PrismaClient,
  payload: OrderJobPayload,
  options: OutboxEnqueueOptions = {},
): Promise<OutboxEnqueueResult> {
  const topic = parseTopic(options.topic ?? OUTBOX_TOPIC);
  if (!topic.ok) return { ok: false, error: topic.error };
  const checked = parseOrderPayload(payload);
  if (!checked.ok) return { ok: false, error: { kind: "invalid_payload", reason: checked.reason } };

  try {
    return await prisma.$transaction(async (tx) => {
      const order = await tx.spike_order.create({ data: { ref: checked.value.ref } });
      const rows = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO spike_outbox (topic, payload)
        VALUES (${topic.value}, ${JSON.stringify(checked.value)}::jsonb)
        RETURNING id::text AS id`;
      const outboxId = rows[0]?.id;
      if (outboxId === undefined) throw new Error("the outbox insert returned no id");

      await options.afterInsert?.(outboxId);
      return { ok: true as const, orderId: order.id, outboxId };
    });
  } catch (error) {
    return { ok: false, error: classify(error) };
  }
}

/**
 * NEGATIVE CONTROL. The same transaction, but the outbox row is written through the OUTER client,
 * which is another connection and not part of the transaction. If the transaction then rolls back
 * the outbox row stays: an orphan. It exists only so a test can show that the rollback test would
 * notice an insert that did not join the transaction. Never use it for real work.
 */
export async function createOrderWithUnenlistedOutbox(
  prisma: PrismaClient,
  payload: OrderJobPayload,
  options: { readonly topic?: string; readonly rollbackAfterInsert: boolean },
): Promise<void> {
  const topic = options.topic ?? OUTBOX_TOPIC;
  try {
    await prisma.$transaction(async (tx) => {
      await tx.spike_order.create({ data: { ref: payload.ref } });
      await prisma.$executeRaw`
        INSERT INTO spike_outbox (topic, payload)
        VALUES (${topic}, ${JSON.stringify(payload)}::jsonb)`; // the outer client, not `tx`
      if (options.rollbackAfterInsert) throw new Error("rollback requested");
    });
  } catch {
    // expected when rollbackAfterInsert is true
  }
}
