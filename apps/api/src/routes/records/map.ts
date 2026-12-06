import type { RecordRow as ContractRecordRow } from "@parity/contracts";
import type { RecordRow as StoredRecordRow } from "@parity/db";

// Response shaping: the database's row becomes the contract's row. Two things happen here and only
// here, so they cannot be forgotten in a second place:
//   - bigint amounts become decimal STRINGS (JSON cannot carry a bigint, and a number would be a float);
//   - the timestamp loses its trailing zeros ("...:00.000000Z" becomes "...:00Z").
// Assigning the result to the contract's type also makes the compiler check that the database enum
// for `kind` and the contract's enum list the same values.

/** "2026-11-03T13:20:00.120000Z" becomes "2026-11-03T13:20:00.12Z"; all-zero decimals vanish. */
export function trimFraction(timestamp: string): string {
  return timestamp.replace(/\.?0+Z$/, "Z");
}

export function toRecordRow(row: StoredRecordRow): ContractRecordRow {
  return {
    id: row.id,
    kind: row.kind,
    accountId: row.accountId,
    accountName: row.accountName,
    reference: row.reference,
    externalId: row.externalId,
    amount: { minor: row.amountMinor.toString(), currency: row.currency },
    net: { minor: row.netMinor.toString(), currency: row.currency },
    occurredAt: trimFraction(row.occurredAt),
    valueDate: row.valueDate,
    voided: row.voided,
  };
}
