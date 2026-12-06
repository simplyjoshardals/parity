import { describe, expect, it } from "vitest";
import {
  RecordListItemSchema,
  RecordRowSchema,
  pageOf,
  type RecordListItem,
} from "../src/index.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// The contract's example (BACKEND_CONTRACT.md section 3.3) with real ids in place of "…".
const contractExample = {
  id: id(1),
  kind: "bank_credit",
  accountId: id(3),
  accountName: "Operations account",
  reference: "stl_002",
  externalId: "bnk-0002",
  amount: { minor: "970000", currency: "NGN" },
  net: { minor: "970000", currency: "NGN" },
  occurredAt: "2026-11-03T13:20:00Z",
  valueDate: "2026-11-03",
  voided: false,
  trail: {
    ownStage: 4,
    summary: "Bank discrepancy of ₦150.00",
    links: [
      { leg: "internal_to_provider", state: "matched" },
      { leg: "payments_to_settlement", state: "matched" },
      {
        leg: "settlement_to_bank",
        state: "disputed",
        difference: { minor: "-15000", currency: "NGN" },
        matchId: id(10),
        exceptionId: id(11),
      },
    ],
  },
};

/** A fresh copy each time, so a test can change it without affecting the next one. */
function item(change: (draft: Record<string, unknown>) => void = () => {}): unknown {
  const draft = structuredClone(contractExample) as Record<string, unknown>;
  change(draft);
  return draft;
}

describe("RecordListItemSchema", () => {
  it("accepts the contract's example and returns it unchanged", () => {
    expect(RecordListItemSchema.parse(contractExample)).toEqual(contractExample);
  });

  it("gives the web app a typed value, not just a yes or no", () => {
    const parsed: RecordListItem = RecordListItemSchema.parse(contractExample);

    expect(parsed.trail.links[2]?.difference?.minor).toBe("-15000");
  });

  describe("rejects a float amount", () => {
    it.each([
      [
        "amount as a JSON number",
        (d: Record<string, unknown>) => (d["amount"] = { minor: 970000, currency: "NGN" }),
      ],
      [
        "amount as a decimal string",
        (d: Record<string, unknown>) => (d["amount"] = { minor: "9700.00", currency: "NGN" }),
      ],
      [
        "net as a JSON float",
        (d: Record<string, unknown>) => (d["net"] = { minor: 9700.5, currency: "NGN" }),
      ],
      ["a bare number instead of money", (d: Record<string, unknown>) => (d["amount"] = 9700.5)],
      [
        "a difference on a link",
        (d: Record<string, unknown>) => {
          const trail = d["trail"] as { links: { difference?: unknown }[] };
          trail.links[2] = {
            ...trail.links[2],
            difference: { minor: -150.5, currency: "NGN" },
          } as never;
        },
      ],
    ])("%s", (_label, change) => {
      expect(RecordListItemSchema.safeParse(item(change)).success).toBe(false);
    });
  });

  it("accepts a record with no merchant reference and no value date", () => {
    const parsed = RecordListItemSchema.safeParse(
      item((d) => {
        d["reference"] = null;
        d["valueDate"] = null;
      }),
    );

    expect(parsed.success).toBe(true);
  });

  it("accepts a bank debit: no stage of its own and three links that do not apply", () => {
    const parsed = RecordListItemSchema.safeParse(
      item((d) => {
        d["kind"] = "bank_debit";
        d["trail"] = {
          ownStage: null,
          summary: "Not part of a payment trail",
          links: [
            { leg: "internal_to_provider", state: "na" },
            { leg: "payments_to_settlement", state: "na" },
            { leg: "settlement_to_bank", state: "na" },
          ],
        };
      }),
    );

    expect(parsed.success).toBe(true);
  });

  it.each([
    ["two links", 2],
    ["four links", 4],
    ["no links", 0],
  ])("rejects a trail with %s", (_label, count) => {
    const result = RecordListItemSchema.safeParse(
      item((d) => {
        const trail = d["trail"] as { links: unknown[] };
        trail.links = Array.from({ length: count }, () => ({
          leg: "internal_to_provider",
          state: "na",
        }));
      }),
    );

    expect(result.success).toBe(false);
  });

  it.each([
    ["an unknown kind", (d: Record<string, unknown>) => (d["kind"] = "cash_deposit")],
    [
      "a stage of 5",
      (d: Record<string, unknown>) => ((d["trail"] as { ownStage: number }).ownStage = 5),
    ],
    [
      "an unknown link state",
      (d: Record<string, unknown>) =>
        ((d["trail"] as { links: { state: string }[] }).links[0]!.state = "ok"),
    ],
    [
      "an unknown leg",
      (d: Record<string, unknown>) =>
        ((d["trail"] as { links: { leg: string }[] }).links[0]!.leg = "bank_to_moon"),
    ],
    [
      "an empty summary",
      (d: Record<string, unknown>) => ((d["trail"] as { summary: string }).summary = ""),
    ],
    ["an empty external id", (d: Record<string, unknown>) => (d["externalId"] = "")],
    ["a missing trail", (d: Record<string, unknown>) => delete d["trail"]],
    ["a missing net", (d: Record<string, unknown>) => delete d["net"]],
    ["voided as text", (d: Record<string, unknown>) => (d["voided"] = "false")],
    ["an id that is not a uuid", (d: Record<string, unknown>) => (d["id"] = "rec-1")],
  ])("rejects %s", (_label, change) => {
    expect(RecordListItemSchema.safeParse(item(change)).success).toBe(false);
  });

  describe("time", () => {
    it.each(["2026-11-03T13:20:00Z", "2026-11-03T13:20:00.123Z"])(
      "accepts occurredAt %s",
      (value) => {
        expect(RecordListItemSchema.safeParse(item((d) => (d["occurredAt"] = value))).success).toBe(
          true,
        );
      },
    );

    it.each([
      ["an offset instead of Z", "2026-11-03T14:20:00+01:00"],
      ["no zone at all", "2026-11-03T13:20:00"],
      ["a date only", "2026-11-03"],
      ["an impossible date", "2026-02-30T00:00:00Z"],
    ])("rejects occurredAt with %s", (_label, value) => {
      expect(RecordListItemSchema.safeParse(item((d) => (d["occurredAt"] = value))).success).toBe(
        false,
      );
    });

    it.each(["2026-13-01", "2026-02-30", "03/11/2026", "2026-11-03T00:00:00Z"])(
      "rejects valueDate %s",
      (value) => {
        expect(RecordListItemSchema.safeParse(item((d) => (d["valueDate"] = value))).success).toBe(
          false,
        );
      },
    );
  });

  it("accepts an id that Postgres would, even if it is not an RFC version 4 uuid", () => {
    const odd = "a1b2c3d4-e5f6-a7b8-c9d0-e1f2a3b4c5d6";

    expect(RecordListItemSchema.safeParse(item((d) => (d["id"] = odd))).success).toBe(true);
  });

  it("strips a field it does not know instead of failing", () => {
    const parsed = RecordListItemSchema.parse(item((d) => (d["internalNote"] = "do not show")));

    expect(parsed).not.toHaveProperty("internalNote");
  });

  it("works inside a page, which is how GET /records will answer", () => {
    const Page = pageOf(RecordListItemSchema);

    expect(Page.safeParse({ items: [contractExample], nextCursor: null }).success).toBe(true);
    expect(
      Page.safeParse({ items: [item((d) => (d["amount"] = 1.5))], nextCursor: null }).success,
    ).toBe(false);
  });
});

describe("RecordRowSchema (the list until the trail exists)", () => {
  const row: Record<string, unknown> = { ...contractExample };
  delete row["trail"];

  it("accepts the contract's example without its trail", () => {
    expect(RecordRowSchema.parse(row)).toEqual(row);
  });

  it("is the list item minus the trail, so the two cannot drift", () => {
    expect(RecordListItemSchema.safeParse(row).success).toBe(false);
    expect(RecordListItemSchema.safeParse({ ...row, trail: contractExample.trail }).success).toBe(
      true,
    );
  });

  it("drops a trail if one is sent, instead of failing", () => {
    expect(RecordRowSchema.parse(contractExample)).not.toHaveProperty("trail");
  });

  it("still rejects a float amount", () => {
    expect(
      RecordRowSchema.safeParse({ ...row, amount: { minor: 9700.5, currency: "NGN" } }).success,
    ).toBe(false);
  });
});
