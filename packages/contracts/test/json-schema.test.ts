import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  PaginationQuerySchema,
  ProblemSchema,
  RecordListItemSchema,
  pageOf,
} from "../src/index.js";

// T0b.5 will generate OpenAPI from these schemas. If one stops converting to JSON Schema, this
// fails now, in the slice that changed it, and not weeks later in the spike.

describe("JSON Schema generation", () => {
  it.each([
    ["Problem", ProblemSchema],
    ["a page of records", pageOf(RecordListItemSchema)],
    ["the pagination query", PaginationQuerySchema],
  ])("converts %s", (_label, schema) => {
    expect(() => z.toJSONSchema(schema, { io: "input" })).not.toThrow();
    expect(() => z.toJSONSchema(schema, { io: "output" })).not.toThrow();
  });

  it("describes a query limit as text with a digits pattern, because that is what arrives", () => {
    const schema = z.toJSONSchema(PaginationQuerySchema, { io: "input" }) as unknown as {
      properties: { limit: { type: string; pattern: string } };
    };

    expect(schema.properties.limit.type).toBe("string");
    expect(schema.properties.limit.pattern).toBe("^\\d{1,3}$");
  });

  it("describes money.minor as text, never as a number, in both directions", () => {
    type MoneyShape = {
      properties: { amount: { properties: { minor: Record<string, unknown> } } };
    };
    const input = z.toJSONSchema(RecordListItemSchema, { io: "input" }) as unknown as MoneyShape;
    const output = z.toJSONSchema(RecordListItemSchema, { io: "output" }) as unknown as MoneyShape;

    expect(input.properties.amount.properties.minor["type"]).toBe("string");
    // The pattern is documented for what a client sends; the response side is documented as text.
    expect(input.properties.amount.properties.minor["pattern"]).toContain("0|-?[1-9]");
    expect(output.properties.amount.properties.minor["type"]).toBe("string");
  });
});
