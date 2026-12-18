// Two strategies that are broken on purpose. They are not candidates: they exist so a clean result
// for the real strategy means something, because the harness is shown to be able to see each failure.
import type { Strategy } from "./types.js";
import { anyAlreadyMatched, createMatch, rejected, type RecordRow } from "./shared.js";

/**
 * Same as strategy 1 except the locks are taken one record at a time in the order the records were
 * picked (random). Two attempts that pick the same two records in opposite order deadlock, and
 * Postgres aborts one after deadlock_timeout (1 s by default), so run it with a small --pool and a
 * small --attempts. Proves the harness meets a real deadlock and the retry path handles it.
 */
export const controlUnorderedLocks: Strategy = {
  name: "control-unordered-locks",
  kind: "control",
  isolation: "ReadCommitted",
  expectedFailures: [],
  async run(tx, { recordIds, leg }) {
    const ids = [...new Set(recordIds)];
    const locked: RecordRow[] = [];
    for (const id of ids) {
      const rows = await tx.$queryRaw<RecordRow[]>`
        SELECT id, amount_minor FROM spike_record WHERE id = ${id}::uuid FOR UPDATE`;
      locked.push(...rows);
    }
    if (locked.length !== ids.length) return rejected("record_not_found");
    if (await anyAlreadyMatched(tx, ids, leg)) return rejected("already_matched");
    return createMatch(tx, leg, locked);
  },
};

/**
 * Check, then insert, with no lock: the classic race. A 5 ms pause between the check and the
 * insert widens the window so a short run shows it. With the index on, the losers fail with a
 * unique violation (the index doing its job); with --index off, the same races become double
 * matches, which proves the auditor can see them.
 */
export const controlNoLock: Strategy = {
  name: "control-no-lock",
  kind: "control",
  isolation: "ReadCommitted",
  expectedFailures: [],
  async run(tx, { recordIds, leg }) {
    const ids = [...new Set(recordIds)];
    const rows = await tx.$queryRaw<RecordRow[]>`
      SELECT id, amount_minor FROM spike_record WHERE id = ANY(${ids}::uuid[])`;
    if (rows.length !== ids.length) return rejected("record_not_found");
    if (await anyAlreadyMatched(tx, ids, leg)) return rejected("already_matched");
    // `SELECT pg_sleep(...)` alone fails: Prisma cannot read a column of type void. Selecting a
    // constant FROM the function avoids it (a finding for RESULT.md, T0b.8).
    await tx.$queryRaw`SELECT 1 AS slept FROM pg_sleep(0.005)`;
    return createMatch(tx, leg, rows);
  },
};
