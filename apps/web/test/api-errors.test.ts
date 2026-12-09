import { ERROR_CODES, ERROR_STATUS } from "@parity/contracts";
import { describe, expect, it } from "vitest";
import { errorFromResponse } from "../lib/api/errors";

const problem = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: "https://parity.example/problems/x",
    title: "A title",
    status: 409,
    code: "VERSION_CONFLICT",
    detail: "It changed.",
    correlationId: "c-body",
    ...extra,
  });

describe("errorFromResponse", () => {
  it.each(ERROR_CODES)("keeps the code %s", (code) => {
    const status = ERROR_STATUS[code];
    const error = errorFromResponse(status, problem({ code, status }), null);

    expect(error).toMatchObject({ kind: "problem", code, status });
  });

  it("carries field errors, the current resource and the body's correlation id", () => {
    const errors = [{ path: "cursor", code: "INVALID_CURSOR", message: "Start again." }];
    const error = errorFromResponse(409, problem({ errors, current: { version: 3 } }), "c-header");

    expect(error).toMatchObject({
      message: "It changed.",
      errors,
      current: { version: 3 },
      correlationId: "c-body",
    });
  });

  it("has empty field errors and a null current resource when the body has none", () => {
    expect(errorFromResponse(409, problem(), null)).toMatchObject({ errors: [], current: null });
  });

  it.each([
    ["an empty body", ""],
    ["a proxy's HTML page", "<html>Bad gateway</html>"],
    ["other JSON", '{"message":"no"}'],
    ["JSON null", "null"],
    ["a code newer than this build", problem({ code: "BRAND_NEW" })],
  ])("falls back to the status for %s", (_name, body) => {
    const error = errorFromResponse(502, body, "c-header");

    expect(error).toMatchObject({
      kind: "http",
      code: null,
      status: 502,
      correlationId: "c-header",
    });
  });
});
