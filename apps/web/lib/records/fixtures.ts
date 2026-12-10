import type { RecordRow } from "@parity/contracts";
import type { RecordsFailed, RecordsFailure, RecordsOk } from "./load";

// Sample data for /dev/states and the tests. One row per kind, plus the awkward ones. Not what mock
// mode serves: that is lib/api/mock/seed-records.ts, which stays inside the contract (ADR 0014).

const ACCOUNT = "00000000-0000-4000-8000-0000000000a1";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const naira = (minor: string) => ({ minor, currency: "NGN" });

const row = (n: number, overrides: Partial<RecordRow>): RecordRow => ({
  id: id(n),
  kind: "bank_credit",
  accountId: ACCOUNT,
  accountName: "Providus operating",
  reference: null,
  externalId: `ext_${n}`,
  amount: naira("970000"),
  net: naira("970000"),
  occurredAt: "2026-11-03T13:20:00Z",
  valueDate: null,
  voided: false,
  ...overrides,
});

export const SAMPLE_ROWS: readonly RecordRow[] = [
  row(1, {
    kind: "internal_payment",
    accountName: "Storefront",
    reference: "ORD-10492",
    externalId: "ord_10492",
    amount: naira("1000000"),
    net: naira("1000000"),
    occurredAt: "2026-11-03T09:05:00Z",
  }),
  row(2, {
    kind: "provider_payment",
    accountName: "Paystack",
    reference: "ORD-10492",
    externalId: "ch_8f2a",
    amount: naira("1000000"),
    net: naira("985000"),
    occurredAt: "2026-11-03T09:06:00Z",
  }),
  row(3, {
    kind: "provider_settlement",
    accountName: "Paystack",
    externalId: "stl_2231",
    amount: naira("970000"),
    net: naira("970000"),
    occurredAt: "2026-11-03T13:20:00Z",
    valueDate: "2026-11-04",
  }),
  row(4, { kind: "bank_credit", externalId: "bnk_88121", occurredAt: "2026-11-03T23:30:00Z" }),
  row(5, {
    kind: "bank_debit",
    externalId: "bnk_88130",
    amount: naira("-15000"),
    net: naira("-15000"),
    occurredAt: "2026-11-04T07:45:00Z",
  }),
  row(6, {
    kind: "provider_refund",
    accountName: "Paystack",
    reference: "ORD-10377",
    externalId: "rf_0041",
    amount: naira("250000"),
    net: naira("250000"),
    occurredAt: "2026-11-02T15:10:00Z",
    voided: true,
  }),
  row(7, {
    kind: "internal_refund",
    accountName: "Storefront",
    reference: "A-reference-that-is-much-longer-than-usual-ORD-2026-11-000000000000012345",
    externalId: "an-external-id-that-is-also-very-long-0000000000000000000000000000000000001",
    // Not a figure <Money> can draw: it shows the invalid mark instead of a guess.
    amount: naira("12.5"),
    net: naira("12.5"),
    occurredAt: "2026-11-01T08:00:00Z",
  }),
];

export const OK_LOAD: RecordsOk = { status: "ok", items: SAMPLE_ROWS, hasMore: false };
export const PARTIAL_LOAD: RecordsOk = { status: "ok", items: SAMPLE_ROWS, hasMore: true };
export const EMPTY_LOAD: RecordsOk = { status: "ok", items: [], hasMore: false };

export const failedLoad = (failure: Partial<RecordsFailure>): RecordsFailed => ({
  status: "failed",
  failure: { kind: "problem", code: null, correlationId: "c-91ab", ...failure },
});
