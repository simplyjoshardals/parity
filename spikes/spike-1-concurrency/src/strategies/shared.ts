// The two steps every strategy shares, so the strategies differ only in HOW they lock.
import type { Tx } from "../db.js";
import type { AttemptOutcome, Leg } from "../types.js";

export type RecordRow = { readonly id: string; readonly amount_minor: bigint };

export function rejected(reason: "already_matched" | "record_not_found"): AttemptOutcome {
  return { status: "rejected", reason };
}

/** The re-check: is any of these records already in an ACTIVE match of this leg? */
export async function anyAlreadyMatched(
  tx: Tx,
  ids: readonly string[],
  leg: Leg,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ source_record_id: string }[]>`
    SELECT source_record_id FROM spike_match_item
    WHERE source_record_id = ANY(${ids}::uuid[]) AND leg = ${leg} AND is_active
    LIMIT 1`;
  return rows.length > 0;
}

/** One match and one item per record, each item allocating the record's whole amount. */
export async function createMatch(
  tx: Tx,
  leg: Leg,
  records: readonly RecordRow[],
): Promise<AttemptOutcome> {
  const match = await tx.spike_match.create({
    data: {
      leg,
      items: {
        create: records.map((record) => ({
          source_record_id: record.id,
          allocated_minor: record.amount_minor,
        })),
      },
    },
    select: { id: true },
  });
  return { status: "matched", matchId: match.id };
}
