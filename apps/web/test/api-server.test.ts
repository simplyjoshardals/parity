import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

// A developer's shell may have API_MODE=mock set. These tests are about the real client unless a
// test says otherwise.
beforeEach(() => {
  vi.stubEnv("API_MODE", "real");
});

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

describe("serverApi in mock mode (ADR 0014)", () => {
  const fetchSpy = () => {
    const spy = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", spy);
    return spy;
  };
  const listWith = async (requestHeaders: Record<string, string>) => {
    incoming.headers = new Headers(requestHeaders);
    return (await serverApi()).records.list();
  };

  it("serves the seeded records and never calls the network", async () => {
    vi.stubEnv("API_MODE", "mock");
    const spy = fetchSpy();

    const page = await listWith({});

    expect(page.items).toHaveLength(29);
    expect(spy).not.toHaveBeenCalled();
  });

  it("follows the scenario header that proxy.ts sets", async () => {
    vi.stubEnv("API_MODE", "mock");

    expect(await listWith({ "x-mock-scenario": "empty" })).toEqual({ items: [], nextCursor: null });
    await expect(listWith({ "x-mock-scenario": "error" })).rejects.toMatchObject({
      kind: "problem",
      code: "INTERNAL_ERROR",
    });
  });

  it("uses ok when the header is empty", async () => {
    vi.stubEnv("API_MODE", "mock");

    expect((await listWith({ "x-mock-scenario": "" })).items).toHaveLength(29);
  });

  it("names a scenario it does not know, and lists the ones it does", async () => {
    vi.stubEnv("API_MODE", "mock");

    await expect(listWith({ "x-mock-scenario": "erorr" })).rejects.toThrow(
      'Unknown mock scenario "erorr". Use one of: ok, empty, error, slow.',
    );
  });

  it("is refused in production, and never reaches the network instead", async () => {
    vi.stubEnv("API_MODE", "mock");
    vi.stubEnv("NODE_ENV", "production");
    const spy = fetchSpy();

    await expect(listWith({})).rejects.toThrow("refused");
    expect(spy).not.toHaveBeenCalled();
  });

  it("refuses an API_MODE it does not know instead of quietly using the real API", async () => {
    vi.stubEnv("API_MODE", "mcok");
    const spy = fetchSpy();

    await expect(listWith({})).rejects.toThrow('API_MODE must be "real" or "mock"');
    expect(spy).not.toHaveBeenCalled();
  });

  it("ignores the scenario header in real mode", async () => {
    const sent = await sentRequest({ "x-mock-scenario": "error" });

    expect(sent.url).toBe("http://127.0.0.1:4000/api/v1/records");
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
