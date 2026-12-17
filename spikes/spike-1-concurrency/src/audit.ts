// The auditor: asks the database, after a round, whether any record ended up in two active matches
// of the same leg. It reads the rows with a GROUP BY and does not depend on the unique index, so it
// still means something when the index is dropped (--index off).
import type { PrismaClient } from "./db.js";
import type { RoundAudit } from "./stats.js";

type AuditRow = {
  double_matched: number;
  matches: number;
  active_items: number;
  empty_matches: number;
};

export async function auditRound(prisma: PrismaClient): Promise<RoundAudit> {
  const rows = await prisma.$queryRaw<AuditRow[]>`
    SELECT
      (SELECT count(*) FROM (
         SELECT 1 FROM spike_match_item WHERE is_active
         GROUP BY source_record_id, leg HAVING count(*) > 1) AS doubled)::int AS double_matched,
      (SELECT count(*) FROM spike_match)::int AS matches,
      (SELECT count(*) FROM spike_match_item WHERE is_active)::int AS active_items,
      (SELECT count(*) FROM spike_match AS m
         WHERE NOT EXISTS (SELECT 1 FROM spike_match_item AS i WHERE i.match_id = m.id))::int AS empty_matches`;
  const row = rows[0];
  if (!row) throw new Error("the audit query returned no row");
  return {
    doubleMatched: row.double_matched,
    matches: row.matches,
    activeItems: row.active_items,
    emptyMatches: row.empty_matches,
  };
}
