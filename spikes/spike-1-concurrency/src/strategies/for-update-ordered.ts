// Strategy 1 (ARCHITECTURE.md section 9): lock the source records with SELECT ... FOR UPDATE in a
// fixed order, re-check inside the lock, then insert. Needs READ COMMITTED (src/attempt.ts sets it):
// after waiting for a lock, the re-check statement takes a fresh snapshot and sees whatever the
// transaction that held the lock committed. Under REPEATABLE READ it would fail with 40001 instead.
//
// Why ORDER BY id is what prevents deadlocks: Postgres puts the row-locking step above the sort, so
// the locks are taken in id order. Two attempts that share records then always queue on the lowest
// shared id first, and neither can hold a record the other needs while waiting for one it holds.
//
// Raw SQL here: the lock (Prisma has no FOR UPDATE) and the re-check (Prisma can express it, but
// the ANY(array) form is one statement instead of one per record). The inserts are plain Prisma.
import type { Strategy } from "./types.js";
import { anyAlreadyMatched, createMatch, rejected, type RecordRow } from "./shared.js";

export const forUpdateOrdered: Strategy = {
  name: "for-update-ordered",
  kind: "candidate",
  isolation: "ReadCommitted",
  expectedFailures: [],
  async run(tx, { recordIds, leg }) {
    const ids = [...new Set(recordIds)];
    const locked = await tx.$queryRaw<RecordRow[]>`
      SELECT id, amount_minor FROM spike_record
      WHERE id = ANY(${ids}::uuid[])
      ORDER BY id
      FOR UPDATE`;
    // A missing row would otherwise lock fewer records than asked and carry on, unprotected.
    if (locked.length !== ids.length) return rejected("record_not_found");
    if (await anyAlreadyMatched(tx, ids, leg)) return rejected("already_matched");
    return createMatch(tx, leg, locked);
  },
};
