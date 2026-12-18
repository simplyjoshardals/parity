// Strategy 5 (ARCHITECTURE.md section 9): transaction-scoped advisory locks, one per record, taken
// in sorted id order, then the re-check and the insert. Runs at READ COMMITTED, so the re-check
// after a wait takes a fresh snapshot and sees what the previous holder committed.
//
// Compared with strategy 1 (FOR UPDATE): nothing is locked in spike_record, so the lock does not
// conflict with the foreign-key share lock that every match_item insert takes on its record, and
// it does not need the record rows to exist. It protects only code that takes it, though: a path
// that forgets the lock is unprotected, and the unique index is still the net.
//
// Details that matter:
// - Order: ids are sorted as strings and locked one statement at a time, so every attempt takes
//   its locks in the same order. A single statement over a sorted subquery would look equivalent,
//   but Postgres does not promise the order in which it evaluates a lock function per row.
// - Key: hashtextextended(text, seed) gives 64 bits from 'spike-1:record:<id>'. The prefix keeps
//   these keys apart from any other advisory lock in the same database. Two ids with the same hash
//   would only serialize needlessly (the lock is re-entrant inside one transaction). The sorted
//   order is by id, not by key, so a collision could in theory break the ordering; at 64 bits that
//   is not a risk worth code here, but it is a reason the unique index stays.
// - Prisma: pg_advisory_xact_lock returns void, and a bare `SELECT pg_advisory_xact_lock(...)`
//   fails because Prisma cannot read a void column (same finding as pg_sleep in controls.ts). The
//   call is wrapped in `SELECT count(*) FROM (SELECT <call>) AS l`, which runs it and returns an int.
import type { Tx } from "../db.js";
import type { Strategy } from "./types.js";
import { anyAlreadyMatched, createMatch, rejected, type RecordRow } from "./shared.js";

/** Takes the locks, sorted, and returns the ids in the order they were locked. Exported for tests. */
export async function lockRecords(tx: Tx, recordIds: readonly string[]): Promise<string[]> {
  const sorted = [...new Set(recordIds)].sort();
  for (const id of sorted) {
    const key = `spike-1:record:${id}`;
    await tx.$queryRaw`
      SELECT count(*)::int AS locked
      FROM (SELECT pg_advisory_xact_lock(hashtextextended(${key}::text, 0))) AS l`;
  }
  return sorted;
}

export const advisoryLock: Strategy = {
  name: "advisory-lock",
  kind: "candidate",
  isolation: "ReadCommitted",
  expectedFailures: [],
  async run(tx, { recordIds, leg }) {
    const ids = await lockRecords(tx, recordIds);
    const rows = await tx.$queryRaw<RecordRow[]>`
      SELECT id, amount_minor FROM spike_record WHERE id = ANY(${ids}::uuid[])`;
    if (rows.length !== ids.length) return rejected("record_not_found");
    if (await anyAlreadyMatched(tx, ids, leg)) return rejected("already_matched");
    return createMatch(tx, leg, rows);
  },
};
