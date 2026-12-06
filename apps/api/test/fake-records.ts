import type { ListRecordsInput, ListRecordsResult, RecordRow } from "@parity/db";
import type { RecordsRepository } from "../src/routes/records/index.js";

// An in-memory repository with the same keyset rule as the SQL one: newest first, ties broken by
// id, "after" means strictly after. Timestamps are fixed-width text, so comparing them as text is
// comparing them in time, exactly like the real column.

export const guid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export function makeRow(n: number, change: Partial<RecordRow> = {}): RecordRow {
  const minute = String(59 - (n % 60)).padStart(2, "0");
  return {
    id: guid(n),
    kind: "bank_credit",
    accountId: guid(3),
    accountName: "Operations account",
    reference: `ref_${n}`,
    externalId: `ext-${n}`,
    amountMinor: BigInt(n) * 1000n,
    netMinor: BigInt(n) * 1000n,
    currency: "NGN",
    occurredAt: `2026-11-03T13:${minute}:00.000000Z`,
    valueDate: "2026-11-03",
    voided: false,
    ...change,
  };
}

export type FakeRecords = {
  readonly repository: RecordsRepository;
  /** Every call the route made, so a test can prove the database was (not) asked. */
  readonly calls: ListRecordsInput[];
};

export function fakeRecords(rows: readonly RecordRow[]): FakeRecords {
  const calls: ListRecordsInput[] = [];
  const ordered = [...rows].sort((a, b) =>
    a.occurredAt === b.occurredAt
      ? b.id.localeCompare(a.id)
      : b.occurredAt.localeCompare(a.occurredAt),
  );
  return {
    calls,
    repository: {
      list: async (input): Promise<ListRecordsResult> => {
        calls.push(input);
        const { after, limit } = input;
        const remaining = after
          ? ordered.filter(
              (row) =>
                row.occurredAt < after.occurredAt ||
                (row.occurredAt === after.occurredAt && row.id < after.id),
            )
          : ordered;
        const page = remaining.slice(0, limit);
        const last = page[page.length - 1];
        return {
          rows: page,
          next:
            remaining.length > limit && last ? { occurredAt: last.occurredAt, id: last.id } : null,
        };
      },
    },
  };
}
