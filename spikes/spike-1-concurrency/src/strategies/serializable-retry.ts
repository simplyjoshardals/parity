// Strategy 3 (ARCHITECTURE.md section 9): no explicit lock at all. The transaction runs at
// SERIALIZABLE, reads, re-checks and inserts; Postgres' serializable snapshot isolation (SSI)
// aborts one of two transactions whose reads and writes cannot be put in a serial order, with
// SQLSTATE 40001, and the retry path runs the loser again.
//
// What to watch in the numbers:
// - SSI tracks what each transaction READ. The re-check reads spike_match_item; with the partial
//   unique index it can read through the index (page-level predicate locks), without it a
//   sequential scan locks the whole table, so almost any two overlapping attempts conflict.
//   `--index off` is therefore the interesting run for this strategy: it is SSI on its own.
// - A transaction that waited on a concurrent insert of the same index key gets 40001, not 23505,
//   when it had read that key first (Postgres 9.6 and later). If a unique violation shows up
//   anyway, the report says so and the run fails; nothing here hides it.
// - Aborted attempts are retried up to --max-retries. An attempt that runs out of retries is a
//   failure, and a retry storm shows as a high `retries per ok` and as failed attempts.
import type { Strategy } from "./types.js";
import { anyAlreadyMatched, createMatch, rejected, type RecordRow } from "./shared.js";

export const serializableRetry: Strategy = {
  name: "serializable-retry",
  kind: "candidate",
  isolation: "Serializable",
  expectedFailures: [],
  async run(tx, { recordIds, leg }) {
    const ids = [...new Set(recordIds)];
    const rows = await tx.$queryRaw<RecordRow[]>`
      SELECT id, amount_minor FROM spike_record WHERE id = ANY(${ids}::uuid[])`;
    if (rows.length !== ids.length) return rejected("record_not_found");
    if (await anyAlreadyMatched(tx, ids, leg)) return rejected("already_matched");
    return createMatch(tx, leg, rows);
  },
};
