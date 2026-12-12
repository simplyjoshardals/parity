// Test-only helpers for the database tests: a Prisma client on recon_spike3 and a clean set of
// tables. The tables are dropped and recreated from sql/schema.sql, which is why the URL is
// validated first (env.ts refuses any database that is not recon_spike3).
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

const SCHEMA_SQL = readFileSync(new URL("../sql/schema.sql", import.meta.url), "utf8");

/** One statement per entry: a prepared statement cannot hold several. */
function statements(sql: string): string[] {
  return sql
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*(?:\r?\n|$)/)
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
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
