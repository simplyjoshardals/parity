import type { RecordKind, RecordRow } from "@parity/contracts";

// The 29 records of db-kit/migrations/seed_dev.sql, in the shape GET /records returns them
// (BACKEND_CONTRACT.md 3.3, without a trail until T2.x). Times are the seed's WAT values written in
// UTC. api-mock-seed.test.ts parses the SQL and fails if this file drifts from it.
// Not the same as lib/records/fixtures.ts: those are hand-made rows for visual states, some of
// them deliberately outside the contract (ADR 0014).

// The seed's own ids, `pg_temp.u(n)`.
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const ACCOUNT_NAME: Readonly<Record<number, string>> = {
  1: "Shop backend",
  2: "Paystack (test mode)",
  3: "Operations account",
};

function row(
  id: number,
  account: number,
  kind: RecordKind,
  externalId: string,
  reference: string,
  amountMinor: string,
  netMinor: string,
  occurredAt: string,
  valueDate: string | null,
): RecordRow {
  return {
    id: uid(id),
    kind,
    accountId: uid(account),
    accountName: ACCOUNT_NAME[account] ?? "",
    reference,
    externalId,
    amount: { minor: amountMinor, currency: "NGN" },
    net: { minor: netMinor, currency: "NGN" },
    occurredAt,
    valueDate,
    voided: false,
  };
}

// Columns: id, account, kind, external id, reference, amount, net, occurred at (UTC), value date.
// One row per line reads as a table and matches the SQL it was copied from, so Prettier skips it.
// prettier-ignore
export const SEED_RECORDS: readonly RecordRow[] = [
  row(101, 1, "internal_payment", "ORD-1001", "ORD-1001", "500000", "500000", "2026-11-02T09:15:00Z", null),
  row(102, 1, "internal_payment", "ORD-1002", "ORD-1002", "1000000", "1000000", "2026-11-02T10:40:00Z", null),
  row(103, 1, "internal_payment", "ORD-1003", "ORD-1003", "200000", "200000", "2026-11-03T08:05:00Z", null),
  row(104, 1, "internal_payment", "ORD-1004", "ORD-1004", "300000", "300000", "2026-11-03T08:30:00Z", null),
  row(105, 1, "internal_payment", "ORD-1005", "ORD-1005", "450000", "450000", "2026-11-03T13:10:00Z", null),
  row(106, 1, "internal_payment", "ORD-1006", "ORD-1006", "800000", "800000", "2026-11-03T15:45:00Z", null),
  row(107, 1, "internal_payment", "ORD-1007", "ORD-1007", "150000", "150000", "2026-11-04T07:20:00Z", null),
  row(108, 1, "internal_payment", "ORD-1008", "ORD-1008", "600000", "600000", "2026-11-04T11:00:00Z", null),
  row(109, 1, "internal_payment", "ORD-1009", "ORD-1009", "250000", "250000", "2026-11-04T14:30:00Z", null),
  row(110, 1, "internal_refund", "RFD-1006", "ORD-1006", "300000", "300000", "2026-11-04T09:00:00Z", null),
  row(201, 2, "provider_payment", "ch_1001", "ORD-1001", "500000", "492500", "2026-11-02T09:16:00Z", null),
  row(202, 2, "provider_payment", "ch_1002", "ORD-1002", "1000000", "985000", "2026-11-02T10:41:00Z", null),
  row(203, 2, "provider_payment", "ch_1003", "ORD-1003", "200000", "197000", "2026-11-03T08:06:00Z", null),
  row(204, 2, "provider_payment", "ch_1004", "ORD-1004", "300000", "295500", "2026-11-03T08:31:00Z", null),
  row(205, 2, "provider_payment", "ch_1005", "ORD-1005", "450000", "443250", "2026-11-03T13:11:00Z", null),
  row(206, 2, "provider_payment", "ch_1006", "ORD-1006", "800000", "788000", "2026-11-03T15:46:00Z", null),
  row(207, 2, "provider_payment", "ch_1007a", "ORD-1007", "150000", "147750", "2026-11-04T07:21:00Z", null),
  row(208, 2, "provider_payment", "ch_1007b", "ORD-1007", "150000", "147750", "2026-11-04T07:21:00Z", null),
  row(209, 2, "provider_payment", "ch_1008", "ORD-1008", "600000", "591000", "2026-11-04T11:01:00Z", null),
  row(210, 2, "provider_refund", "rf_1006", "ORD-1006", "300000", "300000", "2026-11-04T09:02:00Z", null),
  row(301, 2, "provider_settlement", "stl_001", "stl_001", "500000", "492500", "2026-11-03T05:00:00Z", "2026-11-03"),
  row(302, 2, "provider_settlement", "stl_002", "stl_002", "1000000", "985000", "2026-11-03T05:00:00Z", "2026-11-03"),
  row(303, 2, "provider_settlement", "stl_003", "stl_003", "950000", "935750", "2026-11-04T05:00:00Z", "2026-11-04"),
  row(304, 2, "provider_settlement", "stl_004", "stl_004", "800000", "488000", "2026-11-05T05:00:00Z", "2026-11-05"),
  row(305, 2, "provider_settlement", "stl_005", "stl_005", "600000", "591000", "2026-11-05T05:00:00Z", "2026-11-05"),
  row(401, 3, "bank_credit", "bnk-0001", "stl_001", "492500", "492500", "2026-11-03T13:20:00Z", "2026-11-03"),
  row(402, 3, "bank_credit", "bnk-0002", "stl_002", "970000", "970000", "2026-11-03T13:20:00Z", "2026-11-03"),
  row(403, 3, "bank_credit", "bnk-0003", "stl_003", "935750", "935750", "2026-11-04T13:05:00Z", "2026-11-04"),
  row(404, 3, "bank_credit", "bnk-0004", "stl_004", "488000", "488000", "2026-11-05T12:50:00Z", "2026-11-05"),
];
