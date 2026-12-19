// Building and resetting the spike database. Everything here runs only after src/env.ts has
// accepted the URL, because it drops tables and a schema.
import type { PrismaClient } from "./db.js";
import { BOSS_SCHEMA } from "./queue.js";

/** Drops the pgboss schema, so the next boss.start() installs it from scratch. */
export async function dropBossSchema(prisma: PrismaClient): Promise<void> {
  // The schema name is a constant of this package, never input.
  await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${BOSS_SCHEMA} CASCADE`);
}

/** pg-boss needs pgcrypto; the superuser login the spike uses can create it. */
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
