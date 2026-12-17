// Building and resetting the spike database. Everything here runs only after src/env.ts has
// accepted the URL, because it drops and truncates tables.
import { readFileSync } from "node:fs";
import type { PrismaClient } from "./db.js";

const SCHEMA_SQL = readFileSync(new URL("../sql/schema.sql", import.meta.url), "utf8");
export const INDEX_NAME = "spike_match_item_one_active_per_leg";

/** One statement per entry: a prepared statement cannot hold several. */
export function splitStatements(sql: string): string[] {
  return sql
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*(?:\r?\n|$)/)
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

/** Drops and recreates the three tables, seeds `pool` records, and optionally drops the index. */
export async function prepareDatabase(
  prisma: PrismaClient,
  options: { readonly pool: number; readonly indexOn: boolean },
): Promise<void> {
  await prisma.$executeRawUnsafe(
    "DROP TABLE IF EXISTS spike_match_item, spike_match, spike_record CASCADE",
  );
  for (const statement of splitStatements(SCHEMA_SQL)) await prisma.$executeRawUnsafe(statement);
  await prisma.$executeRaw`
    INSERT INTO spike_record (amount_minor) SELECT 100 + g FROM generate_series(1, ${options.pool}::int) AS g`;
  if (!options.indexOn) await prisma.$executeRawUnsafe(`DROP INDEX ${INDEX_NAME}`);
}

/** Empties the matches and leaves the records, so the next round starts with every record free. */
export async function resetMatches(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe("TRUNCATE spike_match_item, spike_match");
}

/** All record ids, in a fixed order, so a seed picks the same records in every process. */
export async function loadRecordIds(prisma: PrismaClient): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM spike_record ORDER BY id`;
  return rows.map((row) => row.id);
}
