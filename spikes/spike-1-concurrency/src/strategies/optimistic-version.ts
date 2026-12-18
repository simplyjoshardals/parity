// Strategy 2 (ARCHITECTURE.md section 9): optimistic. Read the records with their version, re-check
// that none is matched, then bump every version with a compare-and-swap (`... WHERE version = the
// one I read`). If fewer rows were updated than records, somebody else got there first: throw, roll
// back, and let the retry path run the attempt again, which now finds the winner's match and
// rejects. Runs at READ COMMITTED (src/attempt.ts).
//
// Why this is correct: any match that commits after the version read bumped the version of every
// record it shares with us, so our compare-and-swap cannot succeed; any match committed before the
// re-check is seen by the re-check. An UPDATE that meets a row another transaction is still
// updating waits for it, then re-evaluates the WHERE on the new row version and skips the row.
//
// What it costs, and why the spike measures it anyway:
// - It WRITES to the source records. The real source_record is immutable (DATA_MODEL.md section 4),
//   and the version of the real schema is on `match`. Adopting this would mean a mutable column on
//   the table the design keeps append-only.
// - The UPDATE takes row locks until commit, in the order its join visits the rows, and nothing here
//   sorts them (strategy 1 does). The rows come back from the SELECT in heap order, the same for
//   every attempt, and no deadlock showed in the smoke runs (including 16 workers on 60 records),
//   but nothing guarantees that order: a different plan could produce opposite orders and a
//   deadlock. If one does, it is retried like a conflict.
// - A record's version moves when ANY leg matches it, so a match on one leg can make an attempt on
//   another leg conflict for nothing. The harness runs one leg at a time, so this does not show.
import type { Tx } from "../db.js";
import { OptimisticConflictError } from "../errors.js";
import type { Strategy } from "./types.js";
import { anyAlreadyMatched, createMatch, rejected, type RecordRow } from "./shared.js";

export type VersionedRow = RecordRow & { readonly version: number };

/**
 * The compare-and-swap: bumps the version of every row whose version is still the one that was
 * read, and returns how many rows that was. Fewer than `rows.length` means a conflict. Exported so
 * a test can drive it against a second transaction.
 */
export async function bumpVersions(tx: Tx, rows: readonly VersionedRow[]): Promise<number> {
  return tx.$executeRaw`
    UPDATE spike_record AS r SET version = r.version + 1
    FROM unnest(${rows.map((row) => row.id)}::uuid[], ${rows.map((row) => row.version)}::int[])
      AS seen(id, version)
    WHERE r.id = seen.id AND r.version = seen.version`;
}
export const optimisticVersion: Strategy = {
  name: "optimistic-version",
  kind: "candidate",
  isolation: "ReadCommitted",
  expectedFailures: [],
  async run(tx, { recordIds, leg }) {
    const ids = [...new Set(recordIds)];
    const rows = await tx.$queryRaw<VersionedRow[]>`
      SELECT id, amount_minor, version FROM spike_record WHERE id = ANY(${ids}::uuid[])`;
    if (rows.length !== ids.length) return rejected("record_not_found");
    if (await anyAlreadyMatched(tx, ids, leg)) return rejected("already_matched");

    if ((await bumpVersions(tx, rows)) !== rows.length) throw new OptimisticConflictError();
    return createMatch(tx, leg, rows);
  },
};
