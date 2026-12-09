import { describe, expect, it } from "vitest";
import type { Api } from "../lib/api/create-api";
import { ApiError } from "../lib/api/errors";
import { SAMPLE_ROWS } from "../lib/records/fixtures";
import { failureView } from "../lib/records/failure-copy";
import { loadRecords } from "../lib/records/load";

const apiThat = (list: Api["records"]["list"]): Api => ({ records: { list } });

describe("loadRecords", () => {
  it("returns the rows and whether there are more", async () => {
    const more = apiThat(async () => ({ items: [...SAMPLE_ROWS], nextCursor: "abc" }));
    const last = apiThat(async () => ({ items: [...SAMPLE_ROWS], nextCursor: null }));

    expect(await loadRecords(more)).toEqual({ status: "ok", items: SAMPLE_ROWS, hasMore: true });
    expect(await loadRecords(last)).toMatchObject({ status: "ok", hasMore: false });
  });

  it("turns an ApiError into plain data", async () => {
    const api = apiThat(async () => {
      throw new ApiError({
        kind: "problem",
        message: "Sign in.",
        code: "UNAUTHENTICATED",
        status: 401,
        correlationId: "c-1",
      });
    });

    expect(await loadRecords(api)).toEqual({
      status: "failed",
      failure: { kind: "problem", code: "UNAUTHENTICATED", correlationId: "c-1" },
    });
  });

  it("rethrows anything that is not an ApiError, so a bug is not drawn as a failed load", async () => {
    const api = apiThat(async () => {
      throw new TypeError("a bug");
    });

    await expect(loadRecords(api)).rejects.toThrow("a bug");
  });
});

describe("failureView", () => {
  const view = (
    kind: Parameters<typeof failureView>[0]["kind"],
    code: Parameters<typeof failureView>[0]["code"],
  ) => failureView({ kind, code, correlationId: null });

  it.each([
    ["UNAUTHENTICATED", "You need to sign in to see records."],
    ["FORBIDDEN", "You cannot view records."],
    ["ACCOUNT_DEACTIVATED", "This account has been turned off."],
  ] as const)("%s cannot be fixed by trying again", (code, title) => {
    expect(view("problem", code)).toMatchObject({ title, canRetry: false, icon: "locked" });
  });

  it.each([
    ["network", null],
    ["timeout", null],
    ["problem", "SERVICE_UNAVAILABLE"],
  ] as const)("%s says the service did not answer", (kind, code) => {
    expect(view(kind, code)).toMatchObject({
      title: "Records could not be loaded.",
      canRetry: true,
    });
  });

  it.each([
    ["problem", "INTERNAL_ERROR"],
    ["http", null],
    ["invalid_response", null],
  ] as const)("%s gets the generic words", (kind, code) => {
    expect(view(kind, code)).toMatchObject({
      title: "Something went wrong on our side.",
      canRetry: true,
      icon: "error",
    });
  });
});
