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
