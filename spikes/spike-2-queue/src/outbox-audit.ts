// Spike 2D (T0b.12): looks at spike_outbox with plain SQL, so the evidence does not depend on the
// relay code under test. Like src/audit.ts it runs on a separate pool connection and sees only what
// is committed.
import type { PrismaClient } from "./db.js";

export interface OutboxRowView {
  readonly id: string;
  readonly topic: string;
  readonly state: string;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly lockedUntil: Date | null;
  readonly finishedAt: Date | null;
}

interface RawRow {
  id: string;
  topic: string;
  state: string;
  attempts: number;
  last_error: string | null;
  locked_until: Date | null;
  finished_at: Date | null;
}

function view(row: RawRow): OutboxRowView {
  return {
    id: row.id,
    topic: row.topic,
    state: row.state,
    attempts: row.attempts,
    lastError: row.last_error,
    lockedUntil: row.locked_until,
    finishedAt: row.finished_at,
  };
}

export async function readOutboxRow(
  prisma: PrismaClient,
  id: string,
): Promise<OutboxRowView | null> {
  const rows = await prisma.$queryRaw<RawRow[]>`
    SELECT id::text AS id, topic, state, attempts, last_error, locked_until, finished_at
    FROM spike_outbox WHERE id = ${id}::uuid`;
  const row = rows[0];
  return row === undefined ? null : view(row);
}

/** Every outbox row (any topic) whose payload has this ref, oldest first. */
export async function listOutboxByRef(prisma: PrismaClient, ref: string): Promise<OutboxRowView[]> {
  const rows = await prisma.$queryRaw<RawRow[]>`
    SELECT id::text AS id, topic, state, attempts, last_error, locked_until, finished_at
    FROM spike_outbox WHERE payload->>'ref' = ${ref}
    ORDER BY created_at, id`;
  return rows.map(view);
}

/** Effects of the drain measurements: rows in spike_effect whose ref starts with `prefix`. */
export async function countEffectsWithPrefix(
  prisma: PrismaClient,
  prefix: string,
): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM spike_effect WHERE ref LIKE ${`${prefix}%`}`;
  return rows[0]?.n ?? 0;
}
