// Building and resetting the spike database. Everything here runs only after src/env.ts has
// accepted the URL, because it drops tables and a schema.
import type { PrismaClient } from "./db.js";
import { BOSS_SCHEMA } from "./queue.js";

/** Drops the pgboss schema, so the next boss.start() installs it from scratch. */
export async function dropBossSchema(prisma: PrismaClient): Promise<void> {
  // The schema name is a constant of this package, never input.
  await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${BOSS_SCHEMA} CASCADE`);
}

/**
 * Creates the business table. The pgcrypto line predates 2C and is kept so 2A and 2B run as they
 * did: pg-boss itself does NOT need pgcrypto (2C installs it with the extension absent, and
 * gen_random_uuid() has been in PostgreSQL itself since 13).
 */
export async function prepareBusinessTable(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe("CREATE EXTENSION IF NOT EXISTS pgcrypto");
  await prisma.$executeRawUnsafe("DROP TABLE IF EXISTS spike_order");
  await prisma.$executeRawUnsafe(`
    CREATE TABLE spike_order (
      id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      ref        text NOT NULL UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
}

/** Empties the business table and the jobs of one queue, so every test starts from nothing. */
export async function clearData(prisma: PrismaClient, queue: string): Promise<void> {
  await prisma.$executeRawUnsafe("TRUNCATE spike_order");
  await prisma.$executeRaw`DELETE FROM pgboss.job WHERE name = ${queue}`;
}
/**
 * Spike 2B (T0b.10): the two tables the handler writes. `spike_effect` is the business effect and
 * its unique key is the idempotency key. `spike_partial` is what a killed worker leaves behind.
 */
export async function prepareEffectTables(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe("DROP TABLE IF EXISTS spike_effect");
  await prisma.$executeRawUnsafe("DROP TABLE IF EXISTS spike_partial");
  await prisma.$executeRawUnsafe(`
    CREATE TABLE spike_effect (
      idempotency_key text PRIMARY KEY,
      ref             text NOT NULL,
      applied_at      timestamptz NOT NULL DEFAULT now()
    )`);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE spike_partial (
      ref        text PRIMARY KEY,
      written_at timestamptz NOT NULL DEFAULT now()
    )`);
}

/** Empties all three spike tables and the jobs of the given queues, so every 2B test starts clean. */
export async function clearScenarioData(
  prisma: PrismaClient,
  queues: readonly string[],
): Promise<void> {
  await prisma.$executeRawUnsafe("TRUNCATE spike_order, spike_effect, spike_partial");
  await prisma.$executeRaw`DELETE FROM pgboss.job WHERE name = ANY(${[...queues]}::text[])`;
}

/**
 * Spike 2C (T0b.11): the runtime roles get exactly the table access the business code uses. The
 * spike tables are created by the superuser, so the roles have nothing on them until this runs.
 * Call it after prepareBusinessTable and prepareEffectTables (which recreate the tables).
 */
export async function grantRuntimeAccess(prisma: PrismaClient): Promise<void> {
  // The API writes the order row (INSERT ... RETURNING needs SELECT too).
  await prisma.$executeRawUnsafe("GRANT SELECT, INSERT ON spike_order TO recon_api");
  // The worker writes the effect, and the transactional handler writes the partial row.
  await prisma.$executeRawUnsafe(
    "GRANT SELECT, INSERT ON spike_effect, spike_partial TO recon_worker",
  );
}
