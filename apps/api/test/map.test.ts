import { RecordRowSchema } from "@parity/contracts";
import { describe, expect, it } from "vitest";
import { toRecordRow, trimFraction } from "../src/routes/records/map.js";
import { makeRow } from "./fake-records.js";

describe("toRecordRow", () => {
  it("turns bigint amounts into decimal strings", () => {
    const row = toRecordRow(makeRow(1, { amountMinor: 970000n, netMinor: 955000n }));

    expect(row.amount).toEqual({ minor: "970000", currency: "NGN" });
    expect(row.net).toEqual({ minor: "955000", currency: "NGN" });
    expect(typeof row.amount.minor).toBe("string");
  });

  it.each([0n, 1n, 9007199254740991n, 9007199254740993n, 9223372036854775807n])(
    "keeps %s exact (a JSON number would round past 2^53)",
    (amount) => {
      const row = toRecordRow(makeRow(1, { amountMinor: amount, netMinor: amount }));

      expect(row.amount.minor).toBe(amount.toString());
      expect(BigInt(row.amount.minor)).toBe(amount);
    },
  );

  it("is what the contract's row schema accepts", () => {
    expect(RecordRowSchema.safeParse(toRecordRow(makeRow(7))).success).toBe(true);
  });

  it("passes nulls through: no reference, no value date", () => {
    const row = toRecordRow(makeRow(1, { reference: null, valueDate: null }));

    expect(row.reference).toBeNull();
    expect(row.valueDate).toBeNull();
  });

  it("does not mutate or leak extra fields", () => {
    const row = toRecordRow(makeRow(1));

    expect(Object.keys(row).sort()).toEqual(
      [
        "accountId",
        "accountName",
        "amount",
        "externalId",
        "id",
        "kind",
        "net",
        "occurredAt",
        "reference",
        "valueDate",
        "voided",
      ].sort(),
    );
  });
});

describe("trimFraction", () => {
  it.each([
    ["2026-11-03T13:20:00.000000Z", "2026-11-03T13:20:00Z"],
    ["2026-11-03T13:20:10.000000Z", "2026-11-03T13:20:10Z"],
    ["2026-11-03T13:20:00.500000Z", "2026-11-03T13:20:00.5Z"],
    ["2026-11-03T13:20:00.120000Z", "2026-11-03T13:20:00.12Z"],
    ["2026-11-03T13:20:00.123456Z", "2026-11-03T13:20:00.123456Z"],
    ["2026-11-03T13:20:00.000001Z", "2026-11-03T13:20:00.000001Z"],
    ["2026-11-03T13:20:00.100001Z", "2026-11-03T13:20:00.100001Z"],
  ])("%s becomes %s", (input, expected) => {
    expect(trimFraction(input)).toBe(expected);
  });
});
