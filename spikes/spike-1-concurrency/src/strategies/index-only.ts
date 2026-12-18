// Strategy 4 (ARCHITECTURE.md section 9): no locking and no re-check. Read the records (the amounts
// and their existence are needed), insert the match, and let the partial unique index
// match_item_one_active_per_leg decide. The loser's insert fails with 23505 and the transaction
// rolls back. That is this strategy working, not a defect, so `unique_violation` is listed in
// `expectedFailures`; it is still counted and printed.
//
// Two things this strategy is for:
// - It shows what the index alone does. `--index off` removes the only protection it has, so that
//   run is expected to FAIL with double matches: the index is the net, not an optional extra.
// - It shows the price of using a failed transaction as the answer: every attempt on a record that
//   is already matched also ends in a rollback, because nothing here looks first. The variant most
//   code would write (look first, insert, rely on the index only for the race) is
//   control-no-lock without its 5 ms pause.
//
// Items are inserted in the order the records were picked, which is random, so two attempts on
// overlapping sets queue on each other's uncommitted index entries in opposite orders and can
// deadlock. Sorting would add the ordering that strategy 1 already has, so it is not done here.
import type { Strategy } from "./types.js";
import { createMatch, rejected, type RecordRow } from "./shared.js";

export const indexOnly: Strategy = {
  name: "index-only",
  kind: "candidate",
  isolation: "ReadCommitted",
  expectedFailures: ["unique_violation"],
  async run(tx, { recordIds, leg }) {
    const ids = [...new Set(recordIds)];
    const rows = await tx.$queryRaw<RecordRow[]>`
      SELECT id, amount_minor FROM spike_record WHERE id = ANY(${ids}::uuid[])`;
    if (rows.length !== ids.length) return rejected("record_not_found");
    return createMatch(tx, leg, rows);
  },
};
