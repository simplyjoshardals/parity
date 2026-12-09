import { afterEach, describe, expect, it, vi } from "vitest";
import { browserApi } from "../lib/api/browser";
import { createApi } from "../lib/api/create-api";
import { ApiError } from "../lib/api/errors";
import { makeFetcher, type FetcherConfig } from "../lib/api/fetcher";

const row = {
  id: "00000000-0000-4000-8000-000000000001",
  kind: "bank_credit",
  accountId: "00000000-0000-4000-8000-000000000002",
  accountName: "Bank",
  reference: null,
  externalId: "bnk_1",
  amount: { minor: "970000", currency: "NGN" },
  net: { minor: "970000", currency: "NGN" },
  occurredAt: "2026-11-03T13:20:00Z",
  valueDate: null,
  voided: false,
};
const page = { items: [row], nextCursor: null };

function stubFetch(answer: (url: string, init: RequestInit) => Promise<Response>) {
  const spy = vi.fn(answer);
  vi.stubGlobal("fetch", spy);
  return spy;
}
const respond = (body: unknown, init?: ResponseInit) => async () =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), init);

/** Waits until the request's signal aborts, as a real fetch to a hung server would. */
const hang = (_url: string, init: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    const signal = init.signal;
    if (signal?.aborted) reject(signal.reason);
    signal?.addEventListener("abort", () => reject(signal.reason));
  });

const api = (config: Partial<FetcherConfig> = {}) =>
  createApi(makeFetcher({ baseUrl: "http://api.test/api/v1", ...config }));

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof ApiError)) throw new Error(`expected an ApiError, got ${String(error)}`);
  return error;
}

afterEach(() => vi.unstubAllGlobals());

describe("records.list", () => {
  it("asks for /records with no query by default, uncached", async () => {
    const fetchSpy = stubFetch(respond(page));

    await expect(api().records.list()).resolves.toEqual(page);
    expect(fetchSpy).toHaveBeenCalledWith(
      "http://api.test/api/v1/records",
      expect.objectContaining({ method: "GET", cache: "no-store" }),
    );
  });

  it("encodes the limit and the cursor", async () => {
    const fetchSpy = stubFetch(respond(page));

    await api().records.list({ limit: 10, cursor: "a&b=c d" });
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      "http://api.test/api/v1/records?limit=10&cursor=a%26b%3Dc+d",
    );
  });

  it("uses a relative URL and the same-origin cookie in the browser", async () => {
    const fetchSpy = stubFetch(respond(page));

    await browserApi.records.list();
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/v1/records",
      expect.objectContaining({ credentials: "same-origin" }),
    );
  });
});

describe("response validation", () => {
  const floatMoney = { items: [{ ...row, amount: { minor: 9700.5, currency: "NGN" } }] };

  it("is on in tests and names where the contract is broken", async () => {
    stubFetch(respond({ ...floatMoney, nextCursor: null }));

    const error = await failure(api().records.list());
    expect(error).toMatchObject({ kind: "invalid_response", status: 200 });
    expect(error.message).toContain("items.0.amount.minor");
  });

  it("is off in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    stubFetch(respond(floatMoney));

    await expect(api().records.list()).resolves.toEqual(floatMoney);
    vi.unstubAllEnvs();
  });

  it("returns the body as received, extra fields included", async () => {
    const newer = { ...page, addedLater: true };
    stubFetch(respond(newer));

    await expect(api().records.list()).resolves.toEqual(newer);
  });

  it.each([true, false])("rejects a success that is not JSON (validate: %s)", async (validate) => {
    stubFetch(respond("<html>"));

    expect((await failure(api({ validate }).records.list())).kind).toBe("invalid_response");
  });
});

describe("failed requests", () => {
  it("maps a problem response", async () => {
    stubFetch(
      respond(
        {
          type: "https://parity.example/problems/unauthenticated",
          title: "Authentication required",
          status: 401,
          code: "UNAUTHENTICATED",
          detail: "Sign in to continue.",
          correlationId: "c-1",
        },
        { status: 401, headers: { "content-type": "application/problem+json" } },
      ),
    );

    const error = await failure(api().records.list());
    expect(error).toMatchObject({ kind: "problem", code: "UNAUTHENTICATED", status: 401 });
  });

  it("takes the reference from the response header when there is no problem body", async () => {
    stubFetch(respond("oops", { status: 502, headers: { "x-correlation-id": "c-proxy" } }));

    const error = await failure(api().records.list());
    expect(error).toMatchObject({ kind: "http", status: 502, correlationId: "c-proxy" });
  });

  it("reports an unreachable API with the id it sent", async () => {
    stubFetch(() => Promise.reject(new TypeError("fetch failed")));

    const config = { headers: { "x-correlation-id": "c-sent" } };
    const error = await failure(api(config).records.list());
    expect(error).toMatchObject({ kind: "network", status: null, correlationId: "c-sent" });
  });

  it("times out a hung request", async () => {
    stubFetch(hang);

    expect((await failure(api({ timeoutMs: 20 }).records.list())).kind).toBe("timeout");
  });

  it("reports a connection that drops while the body is arriving", async () => {
    stubFetch(async () => {
      const broken = new ReadableStream({ start: (c) => c.error(new TypeError("reset")) });
      return new Response(broken, { status: 200 });
    });

    const error = await failure(api().records.list());
    expect(error).toMatchObject({ kind: "network", status: 200 });
  });

  it("rethrows the caller's own abort untouched", async () => {
    stubFetch(hang);
    const controller = new AbortController();
    const request = api().records.list({}, { signal: controller.signal });
    controller.abort();

    await expect(request).rejects.toMatchObject({ name: "AbortError" });
  });
});
