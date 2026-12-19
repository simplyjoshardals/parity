// Spike 2 (T0b.9): looks at the database directly, with plain SQL on pgboss.job, so the evidence
// does not depend on the pg-boss API under test. These run on Prisma's pool, which is a different
// connection from the one a transaction holds: they see only what is committed.
import type { PrismaClient } from "./db.js";

export async function countOrders(prisma: PrismaClient, ref: string): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM spike_order WHERE ref = ${ref}`;
  return rows[0]?.n ?? 0;
}

export async function countJobsById(
  prisma: PrismaClient,
  queue: string,
  jobId: string,
): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM pgboss.job WHERE name = ${queue} AND id = ${jobId}::uuid`;
  return rows[0]?.n ?? 0;
}

/** Counts by payload, so a job can not hide behind an id the test never saw. */
export async function countJobsByRef(
  prisma: PrismaClient,
  queue: string,
  ref: string,
): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM pgboss.job WHERE name = ${queue} AND data->>'ref' = ${ref}`;
  return rows[0]?.n ?? 0;
}

export async function jobState(
  prisma: PrismaClient,
  queue: string,
  jobId: string,
): Promise<string | null> {
  const rows = await prisma.$queryRaw<{ state: string }[]>`
    SELECT state::text AS state FROM pgboss.job WHERE name = ${queue} AND id = ${jobId}::uuid`;
  return rows[0]?.state ?? null;
}
export interface JobRow {
  readonly id: string;
  readonly state: string;
  readonly retryCount: number;
}

/** Every job of a queue whose payload has this ref, oldest first. */
export async function listJobs(
  prisma: PrismaClient,
  queue: string,
  ref: string,
): Promise<JobRow[]> {
  const rows = await prisma.$queryRaw<{ id: string; state: string; retry_count: number }[]>`
    SELECT id::text AS id, state::text AS state, retry_count
    FROM pgboss.job WHERE name = ${queue} AND data->>'ref' = ${ref}
    ORDER BY created_on, id`;
  return rows.map((row) => ({ id: row.id, state: row.state, retryCount: row.retry_count }));
}

/** Rows in spike_effect for this ref: the business effect. The tests expect exactly 0 or 1. */
export async function countEffects(prisma: PrismaClient, ref: string): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM spike_effect WHERE ref = ${ref}`;
  return rows[0]?.n ?? 0;
}

/** Rows in spike_partial for this ref: what a worker wrote before it was killed. */
export async function countPartialWrites(prisma: PrismaClient, ref: string): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM spike_partial WHERE ref = ${ref}`;
  return rows[0]?.n ?? 0;
}
