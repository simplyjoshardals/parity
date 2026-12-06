import { describe, expect, it } from "vitest";
import { MoneySchema, PaginationQuerySchema, pageOf } from "../src/index.js";

describe("PaginationQuerySchema", () => {
  it("defaults the limit to 50 and leaves the cursor out", () => {
    expect(PaginationQuerySchema.parse({})).toEqual({ limit: 50 });
  });

  it("turns the text limit of a query string into a number", () => {
    expect(PaginationQuerySchema.parse({ limit: "7", cursor: "abc" })).toEqual({
      limit: 7,
      cursor: "abc",
    });
  });

  it.each(["1", "100", "050"])("accepts limit=%s", (limit) => {
    expect(PaginationQuerySchema.safeParse({ limit }).success).toBe(true);
  });

  it.each([
    ["zero", "0"],
    ["one over the maximum", "101"],
    ["negative", "-1"],
    ["a decimal", "5.5"],
    ["an exponent", "1e1"],
    ["empty", ""],
    ["spaces", " 7 "],
    ["letters", "abc"],
    ["a plus sign", "+7"],
    ["four digits", "1000"],
    ["a JSON number, not query text", 7],
  ])("rejects limit: %s", (_label, limit) => {
    expect(PaginationQuerySchema.safeParse({ limit }).success).toBe(false);
  });

  it("rejects an empty cursor and one that is too long", () => {
    expect(PaginationQuerySchema.safeParse({ cursor: "" }).success).toBe(false);
    expect(PaginationQuerySchema.safeParse({ cursor: "x".repeat(513) }).success).toBe(false);
    expect(PaginationQuerySchema.safeParse({ cursor: "x".repeat(512) }).success).toBe(true);
  });

  it("rejects a parameter it does not know (VALIDATION_FAILED in the API)", () => {
    expect(PaginationQuerySchema.safeParse({ limit: "10", page: "2" }).success).toBe(false);
  });
});

describe("pageOf", () => {
  const MoneyPage = pageOf(MoneySchema);
  const money = { minor: "100", currency: "NGN" };

  it("accepts a page with a next cursor and the last page with null", () => {
    expect(MoneyPage.safeParse({ items: [money], nextCursor: "abc" }).success).toBe(true);
    expect(MoneyPage.safeParse({ items: [], nextCursor: null }).success).toBe(true);
  });

  it("needs nextCursor to be present, so the end of the list is never implied", () => {
    expect(MoneyPage.safeParse({ items: [money] }).success).toBe(false);
  });

  it("rejects an empty or non-string cursor", () => {
    expect(MoneyPage.safeParse({ items: [], nextCursor: "" }).success).toBe(false);
    expect(MoneyPage.safeParse({ items: [], nextCursor: 2 }).success).toBe(false);
  });

  it("validates every item, and says which one is wrong", () => {
    const result = MoneyPage.safeParse({
      items: [money, { minor: 12.5, currency: "NGN" }],
      nextCursor: null,
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["items", 1, "minor"]);
  });
});
