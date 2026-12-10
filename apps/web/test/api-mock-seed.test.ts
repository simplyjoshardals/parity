import { readFileSync } from "node:fs";
import { pageOf, RecordRowSchema, type RecordRow } from "@parity/contracts";
import { describe, expect, it } from "vitest";
import { SEED_RECORDS } from "../lib/api/mock/seed-records";

// The fixture is a copy of db-kit/migrations/seed_dev.sql. This test reads the SQL itself and
// compares, so the two cannot drift apart without a failing test.

const SQL = readFileSync(
  new URL("../../../db-kit/migrations/seed_dev.sql", import.meta.url),
  "utf8",
).replaceAll("\r", "");

const uid = (n: string) => `00000000-0000-4000-8000-${n.padStart(12, "0")}`;

function accountNames(): Map<string, string> {
  const block = SQL.split("INSERT INTO source_account")[1]?.split(";")[0] ?? "";
  const names = new Map<string, string>();
  for (const m of block.matchAll(/\(pg_temp\.u\((\d+)\),\s*'\w+',\s*'([^']+)'/g)) {
    names.set(m[1] ?? "", m[2] ?? "");
  }
  return names;
}

// "2026-11-02 10:15+01" is what the SQL writes, and Postgres reads it as an instant.
const utc = (sqlTimestamp: string) =>
  new Date(sqlTimestamp.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00"))
    .toISOString()
    .replace(".000Z", "Z");

const ROW =
  /^\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*'(\w+)'\s*,\s*'([^']*)'\s*,\s*'([^']*)'\s*,\s*(-?\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(-?\d+)\s*,\s*'([^']+)'\s*,\s*(NULL|'[^']+')\s*,\s*(NULL|'[^']+')\s*\)/gm;

function seededRecords(): RecordRow[] {
  const accounts = accountNames();
  const block = SQL.split("INSERT INTO source_record")[1]?.split(") AS v(")[0] ?? "";
  return [...block.matchAll(ROW)].map((m) => ({
    id: uid(m[1] ?? ""),
    kind: RecordRowSchema.shape.kind.parse(m[3]),
    accountId: uid(m[2] ?? ""),
    accountName: accounts.get(m[2] ?? "") ?? "",
    reference: m[5] ?? "",
    externalId: m[4] ?? "",
    amount: { minor: m[6] ?? "", currency: "NGN" },
    net: { minor: m[9] ?? "", currency: "NGN" },
    occurredAt: utc(m[10] ?? ""),
    valueDate: m[11] === "NULL" ? null : (m[11] ?? "").replaceAll("'", ""),
    voided: false,
  }));
}

describe("SEED_RECORDS", () => {
  it("is the 29 records of seed_dev.sql, field for field", () => {
    const fromSql = seededRecords();

    // Guards the parser: if the SQL layout changes and rows are missed, this fails loudly.
    expect(fromSql).toHaveLength(29);
    expect(SEED_RECORDS).toEqual(fromSql);
  });

  it("names every account", () => {
    expect(new Set(SEED_RECORDS.map((record) => record.accountName))).toEqual(
      new Set(["Shop backend", "Paystack (test mode)", "Operations account"]),
    );
  });

  it("satisfies the contract, so no scenario can serve a shape the API would not", () => {
    expect(
      pageOf(RecordRowSchema).safeParse({ items: SEED_RECORDS, nextCursor: null }).success,
    ).toBe(true);
  });

  it("has unique ids", () => {
    expect(new Set(SEED_RECORDS.map((record) => record.id)).size).toBe(SEED_RECORDS.length);
  });
});
