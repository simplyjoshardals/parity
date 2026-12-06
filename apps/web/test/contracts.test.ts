import {
  MoneySchema,
  ProblemSchema,
  RecordListItemSchema,
  pageOf,
  type RecordListItem,
} from "@parity/contracts";
import { describe, expect, it } from "vitest";

// The web app has no code yet (Next.js arrives with the first screen), so this is how the
// workspace shows that it reads the same schemas as the API: it imports only @parity/contracts,
// as ARCHITECTURE.md rule 5 requires, and parses what the API will send.

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// What GET /api/v1/records will answer, as JSON text arriving over the wire.
const responseBody = JSON.stringify({
  items: [
    {
      id: id(1),
      kind: "provider_settlement",
      accountId: id(2),
      accountName: "Paystack (test mode)",
      reference: null,
      externalId: "stl_002",
      amount: { minor: "970000", currency: "NGN" },
      net: { minor: "955000", currency: "NGN" },
      occurredAt: "2026-11-03T13:20:00Z",
      valueDate: null,
      voided: false,
      trail: {
        ownStage: 3,
        summary: "Settlement matched to the bank",
        links: [
          { leg: "internal_to_provider", state: "matched" },
          { leg: "payments_to_settlement", state: "matched" },
          { leg: "settlement_to_bank", state: "pending" },
        ],
      },
    },
  ],
  nextCursor: "b2Zmc2V0OjUw",
});

describe("the web workspace reads the shared contracts", () => {
  it("parses a page of records and gets typed values out of it", () => {
    const page = pageOf(RecordListItemSchema).parse(JSON.parse(responseBody));
    const first: RecordListItem | undefined = page.items[0];

    expect(first?.trail.links).toHaveLength(3);
    // Money arrives as text and becomes a bigint only when the UI needs to calculate.
    expect(BigInt(first?.net.minor ?? "0") - BigInt(first?.amount.minor ?? "0")).toBe(-15000n);
  });

  it("rejects a float amount that a buggy or hostile server sends", () => {
    const tampered = JSON.parse(responseBody) as { items: { amount: unknown }[] };
    const record = tampered.items[0];
    if (record) record.amount = { minor: 9700.5, currency: "NGN" };

    expect(pageOf(RecordListItemSchema).safeParse(tampered).success).toBe(false);
    expect(MoneySchema.safeParse({ minor: 9700.5, currency: "NGN" }).success).toBe(false);
  });

  it("parses an error body, so the UI can branch on its code", () => {
    const problem = ProblemSchema.parse({
      type: "https://parity.example/problems/not-found",
      title: "Not found",
      status: 404,
      code: "NOT_FOUND",
      detail: "The requested resource does not exist.",
      correlationId: "c-91ab3f",
    });

    expect(problem.code).toBe("NOT_FOUND");
  });
});
