// Test-only helpers for the database tests: a Prisma client on recon_spike3 and a clean set of
// tables. The tables are dropped and recreated from the project's migration files (see below), which
// is why the URL is validated first (env.ts refuses any database that is not recon_spike3).
// Every database test file rebuilds the same four tables in the same database, so the files must run
// one after another: `test:db` passes --no-file-parallelism. Run in parallel they fail with 42P01,
// 42P07 and 23505 from the DROP and CREATE statements racing.
import { readFileSync } from "node:fs";
import type { PrismaClient } from "../src/db.js";
import { describeSpikeDatabaseUrlError, parseSpikeDatabaseUrl } from "../src/env.js";

export function readSpikeDatabaseUrl(): string | undefined {
  const raw = process.env["SPIKE_3_DATABASE_URL"];
  if (raw === undefined || raw.trim() === "") return undefined; // the db tests skip themselves
  const parsed = parseSpikeDatabaseUrl(raw);
  if (!parsed.ok) throw new Error(describeSpikeDatabaseUrlError(parsed.error));
  return parsed.url;
}

// The tables are built by the project's own migrations, not by a hand-written copy: the placeholder
// (the db-kit stub), migration 0003's CHECK, and the T0b.3 follow-up that makes the stub the real
// Better Auth shape. A drift between this spike and the project is therefore impossible by construction.
const MIGRATIONS_DIR = new URL("../../../packages/db/prisma/migrations/", import.meta.url);
const AUTH_MIGRATIONS = [
  "20261204000025_auth_placeholder",
  "20261204000030_auth_constraints",
  "20261204000140_auth_real_tables",
] as const;
/** The wrapper is for the owner login. The spike connects as a superuser to a database without that role. */
const WRAPPER_STATEMENTS = new Set(["SET ROLE recon_owner", "RESET ROLE"]);

const SCHEMA_SQL = AUTH_MIGRATIONS.map((folder) =>
  readFileSync(new URL(`${folder}/migration.sql`, MIGRATIONS_DIR), "utf8"),
).join("\n");

/** One statement per entry: a prepared statement cannot hold several. */
function statements(sql: string): string[] {
  return sql
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*(?:\r?\n|$)/)
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0 && !WRAPPER_STATEMENTS.has(statement));
}

export async function rebuildAuthTables(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(
    'DROP TABLE IF EXISTS "session", "account", "verification", "user" CASCADE',
  );
  for (const statement of statements(SCHEMA_SQL)) await prisma.$executeRawUnsafe(statement);
}

export async function emptyAuthTables(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe('TRUNCATE "session", "account", "verification", "user" CASCADE');
}
