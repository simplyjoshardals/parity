import { afterEach, describe, expect, it, vi } from "vitest";
import { apiBaseUrl, serverApi } from "../lib/api/server";

const incoming = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => incoming.headers }));

async function sentRequest(requestHeaders: Record<string, string>) {
  incoming.headers = new Headers(requestHeaders);
  const fetchSpy = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
    async () => new Response('{"items":[],"nextCursor":null}'),
  );
  vi.stubGlobal("fetch", fetchSpy);

  await (await serverApi()).records.list();

  const call = fetchSpy.mock.calls[0];
  if (!call) throw new Error("fetch was not called");
  return { url: call[0], headers: new Headers(call[1].headers) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("serverApi", () => {
  it("forwards the cookie header exactly and the caller's correlation id", async () => {
    const cookie = "sid=ab.c%2Fd%3D; pref=a=b/c+d";
    const sent = await sentRequest({ cookie, "x-correlation-id": "c-abc123" });

    expect(sent.headers.get("cookie")).toBe(cookie);
    expect(sent.headers.get("x-correlation-id")).toBe("c-abc123");
  });

  it("sends no cookie header when there is none, and makes a correlation id", async () => {
    const sent = await sentRequest({});

    expect(sent.headers.has("cookie")).toBe(false);
    expect(sent.headers.get("x-correlation-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("replaces a correlation id the API would refuse", async () => {
    const sent = await sentRequest({ "x-correlation-id": "no spaces allowed" });

    expect(sent.headers.get("x-correlation-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("uses API_INTERNAL_URL", async () => {
    vi.stubEnv("API_INTERNAL_URL", "http://api:4000");

    expect((await sentRequest({})).url).toBe("http://api:4000/api/v1/records");
  });
});

describe("apiBaseUrl", () => {
  it.each(["development", "test"])("defaults to the local API in %s", (env) => {
    expect(apiBaseUrl(undefined, env)).toBe("http://127.0.0.1:4000/api/v1");
  });

  it.each(["production", undefined])("requires a value when NODE_ENV is %s", (env) => {
    expect(() => apiBaseUrl(undefined, env)).toThrow("required");
  });

  it("accepts a trailing slash", () => {
    expect(apiBaseUrl("https://api.internal/", "production")).toBe("https://api.internal/api/v1");
  });

  it.each([
    "api:4000",
    "not a url",
    "ftp://api",
    "http://api:4000/api/v1",
    "http://api?x=1",
    "http://user:pass@api",
  ])("refuses %s", (value) => {
    expect(() => apiBaseUrl(value, "production")).toThrow("origin");
  });
});
