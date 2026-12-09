import type { RecordKind } from "@parity/contracts";

// DESIGN.md section 4.8. Record is the generic word, so each kind says which source it came from.
export const RECORD_KIND_LABEL: Record<RecordKind, string> = {
  internal_payment: "Internal payment",
  internal_refund: "Internal refund",
  provider_payment: "Provider payment",
  provider_refund: "Provider refund",
  provider_settlement: "Settlement",
  bank_credit: "Bank credit",
  bank_debit: "Bank debit",
};
