import { describe, expect, it } from "vitest";
import { ProblemSchema } from "../src/index.js";

// Verbatim from BACKEND_CONTRACT.md section 1.1.
const contractExample = {
  type: "https://parity.example/problems/record-already-matched",
  title: "Record already matched",
  status: 409,
  code: "RECORD_ALREADY_MATCHED",
  detail: "One or more records are already in an active match in this leg.",
  correlationId: "c-91ab3f",
  errors: [{ path: "items[1].recordId", code: "ALREADY_MATCHED", message: "Matched in MTH-0012" }],
  current: null,
};

describe("ProblemSchema", () => {
  it("accepts the contract's example", () => {
    expect(ProblemSchema.parse(contractExample)).toEqual(contractExample);
  });

  it("accepts a problem with no field errors and no current resource", () => {
    const minimal: Record<string, unknown> = { ...contractExample };
    delete minimal["errors"];
    delete minimal["current"];

    expect(ProblemSchema.safeParse(minimal).success).toBe(true);
  });

  it("carries the current resource on a version conflict", () => {
    const conflict = {
      ...contractExample,
      status: 409,
      code: "VERSION_CONFLICT",
      current: { id: "abc", version: 4 },
    };

    expect(ProblemSchema.parse(conflict).current).toEqual({ id: "abc", version: 4 });
  });

  it("rejects a code that is not in the catalogue", () => {
    expect(ProblemSchema.safeParse({ ...contractExample, code: "SOMETHING_ELSE" }).success).toBe(
      false,
    );
  });

  it.each([200, 399, 600, 404.5, "404"])("rejects the status %j", (status) => {
    expect(ProblemSchema.safeParse({ ...contractExample, status }).success).toBe(false);
  });

  it.each(["type", "title", "status", "code", "detail", "correlationId"])(
    "requires %s",
    (field) => {
      const incomplete: Record<string, unknown> = { ...contractExample };
      delete incomplete[field];

      expect(ProblemSchema.safeParse(incomplete).success).toBe(false);
    },
  );

  it("rejects a malformed field error", () => {
    const bad = { ...contractExample, errors: [{ path: "reason" }] };

    expect(ProblemSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects a type that is not a URL and an empty correlation id", () => {
    expect(ProblemSchema.safeParse({ ...contractExample, type: "not a url" }).success).toBe(false);
    expect(ProblemSchema.safeParse({ ...contractExample, correlationId: "" }).success).toBe(false);
  });
});
