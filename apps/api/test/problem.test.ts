import { ERROR_STATUS, ProblemSchema } from "@parity/contracts";
import { describe, expect, it } from "vitest";
import {
  buildProblem,
  PROBLEMS,
  ProblemError,
  problemTypeUri,
  type ProblemCode,
} from "../src/problem.js";

describe("problem details", () => {
  it("builds the shape of BACKEND_CONTRACT.md section 1.1", () => {
    expect(buildProblem({ code: "NOT_FOUND", correlationId: "c-91ab3f" })).toEqual({
      type: "https://parity.example/problems/not-found",
      title: "Not found",
      status: 404,
      code: "NOT_FOUND",
      detail: "The requested resource does not exist.",
      correlationId: "c-91ab3f",
    });
  });

  it("includes field errors only when there are some", () => {
    const withErrors = buildProblem({
      code: "VALIDATION_FAILED",
      correlationId: "c-1",
      errors: [{ path: "reason", code: "REQUIRED", message: "Required" }],
    });
    const empty = buildProblem({ code: "VALIDATION_FAILED", correlationId: "c-1", errors: [] });

    expect(withErrors.errors).toHaveLength(1);
    expect(empty).not.toHaveProperty("errors");
  });

  it("turns a code into a kebab-case type URI", () => {
    expect(problemTypeUri("SERVICE_UNAVAILABLE")).toBe(
      "https://parity.example/problems/service-unavailable",
    );
  });

  it("lets a caller override the detail but not the status or title", () => {
    const problem = buildProblem({
      code: "NOT_FOUND",
      correlationId: "c-1",
      detail: "No such id.",
    });

    expect(problem).toMatchObject({ detail: "No such id.", status: 404, title: "Not found" });
  });

  it("gives ProblemError the default detail when none is passed", () => {
    const error = new ProblemError("INTERNAL_ERROR");

    expect(error.detail).toBe(PROBLEMS.INTERNAL_ERROR.detail);
    expect(error.message).toBe(error.detail);
    expect(error.name).toBe("ProblemError");
  });
});

describe("the API's problem table", () => {
  const codes = Object.keys(PROBLEMS) as ProblemCode[];

  // The catalogue in BACKEND_CONTRACT.md is checked against the shared table in packages/contracts.
  it.each(codes)("%s takes its HTTP status from the shared table", (code) => {
    expect(PROBLEMS[code].status).toBe(ERROR_STATUS[code]);
  });

  it.each(codes)("%s builds a problem that the shared schema accepts", (code) => {
    const problem = buildProblem({ code, correlationId: "c-91ab3f" });

    expect(ProblemSchema.safeParse(problem).success).toBe(true);
  });
});
