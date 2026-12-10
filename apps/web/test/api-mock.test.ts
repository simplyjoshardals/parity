import { pageOf, RecordRowSchema, type RecordRow } from "@parity/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api/errors";
import { DEFAULT_TIMEOUT_MS } from "../lib/api/fetcher";
import { MOCK_CORRELATION_ID, SLOW_DELAY_MS, createMockApi } from "../lib/api/mock/create-mock-api";
import { failureView } from "../lib/records/failure-copy";
import { loadRecords } from "../lib/records/load";

afterEach(() => {
  vi.useRealTimers();
});

const idsOf = (items: readonly RecordRow[]) => items.map((item) => item.id);

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error("expected the call to reject");
}

describe("the ok scenario", () => {
  it("returns the 29 seeded records, newest first, with money as strings", async () => {
    const page = await createMockApi("ok").records.list();

    expect(page.items).toHaveLength(29);
    expect(page.nextCursor).toBeNull();
    expect(pageOf(RecordRowSchema).safeParse(page).success).toBe(true);
    expect(page.items.every((item) => typeof item.amount.minor === "string")).toBe(true);
  });

  it("orders by occurredAt descending, then id descending", async () => {
    const { items } = await createMockApi("ok").records.list();

    for (const [index, current] of items.entries()) {
      const next = items[index + 1];
      if (!next) continue;
      const inOrder =
        current.occurredAt > next.occurredAt ||
        (current.occurredAt === next.occurredAt && current.id > next.id);
      expect(inOrder, `${current.externalId} before ${next.externalId}`).toBe(true);
    }
  });

  it("hands out a copy, so a caller cannot change the fixture", async () => {
    const api = createMockApi("ok");
    const first = await api.records.list();
    first.items[0]!.amount.minor = "1";
    first.items.pop();

    const second = await api.records.list();

    expect(second.items).toHaveLength(29);
    expect(second.items[0]!.amount.minor).not.toBe("1");
  });
});

describe("the empty scenario", () => {
  it("returns no records and no cursor", async () => {
    expect(await createMockApi("empty").records.list()).toEqual({ items: [], nextCursor: null });
  });
});

describe("the error scenario", () => {
  it("throws the ApiError the real client throws for a 500 problem body", async () => {
    const error = await rejection(createMockApi("error").records.list());

    expect(error).toMatchObject({
      kind: "problem",
      code: "INTERNAL_ERROR",
      status: 500,
      correlationId: MOCK_CORRELATION_ID,
    });
    expect(MOCK_CORRELATION_ID).toMatch(/^[A-Za-z0-9._-]{1,64}$/);
  });
});

describe("the slow scenario", () => {
  it("answers like ok, but only after the delay", async () => {
    vi.useFakeTimers();
    let settled = false;
    const pending = createMockApi("slow")
      .records.list()
      .finally(() => {
        settled = true;
      });

    await vi.advanceTimersByTimeAsync(SLOW_DELAY_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).items).toHaveLength(29);
  });

  it("stays inside the fetcher's timeout, so it shows the skeleton and not an error", () => {
    expect(SLOW_DELAY_MS).toBeLessThan(DEFAULT_TIMEOUT_MS);
  });

  it("stops waiting when the request is aborted, and never answers", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const pending = createMockApi("slow").records.list({}, { signal: controller.signal });
    const outcome = pending.then(
      () => "answered",
      (reason: unknown) => reason,
    );

    controller.abort();

    expect(await outcome).toBe(controller.signal.reason);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects at once when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      createMockApi("slow").records.list({}, { signal: controller.signal }),
    ).rejects.toBe(controller.signal.reason);
  });
});

describe("limit and cursor", () => {
  it("honours a limit and returns a cursor while there is more", async () => {
    const page = await createMockApi("ok").records.list({ limit: 10 });

    expect(page.items).toHaveLength(10);
    expect(page.nextCursor).not.toBeNull();
  });

  it("walks every record exactly once, in order, then ends with a null cursor", async () => {
    const api = createMockApi("ok");
    const all = await api.records.list({ limit: 100 });
    const seen: RecordRow[] = [];
    let cursor: string | undefined;
    let pages = 0;

    do {
      const page = await api.records.list({ limit: 10, cursor });
      seen.push(...page.items);
      cursor = page.nextCursor ?? undefined;
      pages += 1;
    } while (cursor !== undefined);

    expect(pages).toBe(3);
    expect(idsOf(seen)).toEqual(idsOf(all.items));
  });

  it.each([
    [29, null],
    [28, "cursor"],
    [30, null],
  ] as const)("limit %i: cursor is %s", async (limit, expected) => {
    const page = await createMockApi("ok").records.list({ limit });

    expect(page.nextCursor === null ? null : "cursor").toBe(expected);
  });

  it("returns the one remaining record after a limit of 28", async () => {
    const api = createMockApi("ok");
    const first = await api.records.list({ limit: 28 });
    const second = await api.records.list({ limit: 28, cursor: first.nextCursor ?? "" });

    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
  });

  it.each([0, 101, 1.5, -1, Number.NaN])("rejects limit %s as VALIDATION_FAILED", async (limit) => {
    const error = await rejection(createMockApi("ok").records.list({ limit }));

    expect(error).toMatchObject({ kind: "problem", code: "VALIDATION_FAILED", status: 422 });
    expect(error.errors.map((field) => field.path)).toEqual(["limit"]);
  });

  it.each([
    ["text that is not a cursor", "not-a-cursor"],
    ["valid base64 of the wrong shape", Buffer.from('{"occurredAt":"x"}').toString("base64url")],
    ["valid base64 of non-JSON", Buffer.from("hello").toString("base64url")],
  ])("rejects %s with INVALID_CURSOR", async (_label, cursor) => {
    const error = await rejection(createMockApi("ok").records.list({ cursor }));

    expect(error).toMatchObject({ kind: "problem", code: "VALIDATION_FAILED" });
    expect(error.errors).toEqual([
      expect.objectContaining({ path: "cursor", code: "INVALID_CURSOR" }),
    ]);
  });

  it("rejects an empty cursor as a field error on cursor", async () => {
    const error = await rejection(createMockApi("ok").records.list({ cursor: "" }));

    expect(error.errors.map((field) => field.path)).toEqual(["cursor"]);
  });

  it("validates before choosing a scenario, as the API does", async () => {
    for (const scenario of ["empty", "error"] as const) {
      const error = await rejection(createMockApi(scenario).records.list({ limit: 0 }));
      expect(error.code).toBe("VALIDATION_FAILED");
    }
  });
});

describe("through loadRecords, the way the records page uses it", () => {
  it("ok: a loaded list with nothing more to fetch", async () => {
    const load = await loadRecords(createMockApi("ok"));

    expect(load).toMatchObject({ status: "ok", hasMore: false });
    expect(load.status === "ok" && load.items).toHaveLength(29);
  });

  it("empty: a loaded list with no rows", async () => {
    expect(await loadRecords(createMockApi("empty"))).toEqual({
      status: "ok",
      items: [],
      hasMore: false,
    });
  });

  it("error: a failed load the screen words as a retryable server error, with the reference", async () => {
    const load = await loadRecords(createMockApi("error"));

    expect(load).toEqual({
      status: "failed",
      failure: { kind: "problem", code: "INTERNAL_ERROR", correlationId: MOCK_CORRELATION_ID },
    });
    if (load.status !== "failed") throw new Error("expected a failed load");
    expect(failureView(load.failure)).toMatchObject({
      title: "Something went wrong on our side.",
      canRetry: true,
    });
  });
});
