import { describe, expect, it } from "vitest";
import { fieldErrorsFrom } from "../src/field-errors.js";

describe("fieldErrorsFrom", () => {
  it("writes paths in the contract's notation", () => {
    const errors = fieldErrorsFrom(
      {
        issues: [
          { path: ["items", 1, "recordId"], code: "invalid_type", message: "Required" },
          { path: ["reason"], code: "too_small", message: "Too short" },
        ],
      },
      "body",
    );

    expect(errors).toEqual([
      { path: "items[1].recordId", code: "INVALID_TYPE", message: "Required" },
      { path: "reason", code: "TOO_SMALL", message: "Too short" },
    ]);
  });

  it("names the thing that was parsed when an issue has no path", () => {
    const [error] = fieldErrorsFrom(
      { issues: [{ path: [], code: "custom", message: "No" }] },
      "query",
    );

    expect(error?.path).toBe("query");
  });

  it("makes one error per unknown parameter", () => {
    const errors = fieldErrorsFrom(
      { issues: [{ path: [], code: "unrecognized_keys", message: "x", keys: ["kind", "page"] }] },
      "query",
    );

    expect(errors.map((error) => [error.path, error.code])).toEqual([
      ["kind", "UNKNOWN_PARAMETER"],
      ["page", "UNKNOWN_PARAMETER"],
    ]);
  });

  it("caps the list so a hostile body cannot make a huge response", () => {
    const issues = Array.from({ length: 500 }, (_, i) => ({
      path: [`f${i}`],
      code: "x",
      message: "m",
    }));

    expect(fieldErrorsFrom({ issues }, "body")).toHaveLength(50);
  });

  it("calls a missing value REQUIRED, and a wrong one by Zod's code", () => {
    const errors = fieldErrorsFrom(
      {
        issues: [
          {
            path: ["a"],
            code: "invalid_type",
            message: "Invalid input: expected string, received undefined",
          },
          {
            path: ["b"],
            code: "invalid_type",
            message: "Invalid input: expected string, received number",
          },
        ],
      },
      "body",
    );

    expect(errors.map((error) => error.code)).toEqual(["REQUIRED", "INVALID_TYPE"]);
  });

  it("uses a custom check's own field code", () => {
    const [error] = fieldErrorsFrom(
      {
        issues: [{ path: ["cursor"], code: "custom", message: "No", fieldCode: "INVALID_CURSOR" }],
      },
      "query",
    );

    expect(error?.code).toBe("INVALID_CURSOR");
  });
});
