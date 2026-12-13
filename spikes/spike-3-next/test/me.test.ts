import { describe, expect, it } from "vitest";
import {
  DEFAULT_API_ORIGIN,
  fetchMe,
  loadMe,
  parseApiOrigin,
  type FetchMeOptions,
} from "../lib/me";

const ORIGIN = "http://127.0.0.1:4100";
const USER = { id: "u1", name: "Ada Analyst", email: "ada@example.com", role: "VIEWER" };

type Sent = { readonly url: string; readonly init: RequestInit };

/** A `fetch` that answers with `respond()` and remembers what it was asked. */
function fakeFetch(respond: () => Response | Promise<Response>) {
  const calls: Sent[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond();
  };
  return { fetchImpl, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function run(
  respond: () => Response | Promise<Response>,
  options: Partial<FetchMeOptions> = {},
) {
  const { fetchImpl, calls } = fakeFetch(respond);
  const state = await fetchMe({ origin: ORIGIN, cookie: null, fetchImpl, ...options });
  return { state, calls };
}

function sentHeaders(call: Sent | undefined): Record<string, string> {
  return { ...(call?.init.headers as Record<string, string> | undefined) };
}

describe("fetchMe, what it sends", () => {
  it("asks GET /api/v1/me on the API origin, and never follows a redirect or reads a cache", async () => {
    const { calls } = await run(() => json(200, USER));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${ORIGIN}/api/v1/me`);
    expect(calls[0]?.init.method).toBe("GET");
    expect(calls[0]?.init.redirect).toBe("manual");
    expect(calls[0]?.init.cache).toBe("no-store");
  });

  it("forwards the cookie header byte for byte", async () => {
    const cookie = "better-auth.session_token=abc.def%2Bghi%3D; theme=dark; x=a=b";
    const { calls } = await run(() => json(200, USER), { cookie });
    expect(sentHeaders(calls[0])["cookie"]).toBe(cookie);
  });

  it("sends no cookie header when there is no cookie, or an empty one", async () => {
    for (const cookie of [null, ""]) {
      const { calls } = await run(() => json(200, USER), { cookie });
      expect(Object.keys(sentHeaders(calls[0])), String(cookie)).not.toContain("cookie");
    }
  });
});

describe("fetchMe, what the API says", () => {
  it("200 with a user is signed_in", async () => {
    const { state } = await run(() => json(200, USER));
    expect(state).toEqual({ kind: "signed_in", user: USER });
  });

  it("drops fields it does not know, so a token the API sent by mistake never reaches the page", async () => {
    const { state } = await run(() => json(200, { ...USER, token: "secret-session-token" }));
    expect(state).toEqual({ kind: "signed_in", user: USER });
    expect(JSON.stringify(state)).not.toContain("secret-session-token");
  });

  it("401 with a code is rejected, and carries the API's code", async () => {
    const { state } = await run(() => json(401, { code: "UNAUTHENTICATED" }));
    expect(state).toEqual({ kind: "rejected", status: 401, code: "UNAUTHENTICATED" });
  });

  it("403 is rejected too, with its own code", async () => {
    const { state } = await run(() => json(403, { code: "ACCOUNT_DEACTIVATED" }));
    expect(state).toEqual({ kind: "rejected", status: 403, code: "ACCOUNT_DEACTIVATED" });
  });

  it("a 401 whose body is not a code is still rejected, with code null", async () => {
    for (const body of ["", "<html>nope</html>", "[]", '{"message":"x"}', '{"code":7}']) {
      const { state } = await run(() => new Response(body, { status: 401 }));
      expect(state, body).toEqual({ kind: "rejected", status: 401, code: null });
    }
  });

  it("a redirect is its own state: reported, never followed", async () => {
    const { state, calls } = await run(
      () => new Response(null, { status: 307, headers: { location: "/sign-in" } }),
    );
    expect(state).toEqual({ kind: "unexpected_redirect", status: 307 });
    expect(calls).toHaveLength(1);
  });

  it("any other status is unexpected_status", async () => {
    for (const status of [204, 404, 429, 500, 502]) {
      const { state } = await run(() => new Response(status === 204 ? null : "x", { status }));
      expect(state, String(status)).toEqual({ kind: "unexpected_status", status });
    }
  });

  it("a 200 that is not JSON is invalid_response", async () => {
    const { state } = await run(() => new Response("<html></html>", { status: 200 }));
    expect(state).toEqual({ kind: "invalid_response", status: 200, reason: "not_json" });
  });

  it("a 200 that is not a user is invalid_response, including a role the product does not have", async () => {
    for (const body of [
      {},
      { id: "u1" },
      { ...USER, role: "OWNER" },
      { ...USER, id: "" },
      [USER],
      null,
    ]) {
      const { state } = await run(() => json(200, body));
      expect(state, JSON.stringify(body)).toEqual({
        kind: "invalid_response",
        status: 200,
        reason: "wrong_shape",
      });
    }
  });
});

describe("fetchMe, when the API cannot be asked", () => {
  it("a refused connection is unreachable (network)", async () => {
    const { state } = await run(() => {
      throw new TypeError("fetch failed");
    });
    expect(state).toEqual({ kind: "unreachable", reason: "network" });
  });

  it("a body that fails halfway is unreachable (network), not a crash", async () => {
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("connection reset"));
      },
    });
    const { state } = await run(() => new Response(broken, { status: 200 }));
    expect(state).toEqual({ kind: "unreachable", reason: "network" });
  });

  it("no answer in time is unreachable (timeout)", async () => {
    const fetchImpl: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const state = await fetchMe({ origin: ORIGIN, cookie: null, fetchImpl, timeoutMs: 20 });
    expect(state).toEqual({ kind: "unreachable", reason: "timeout" });
  });
});

describe("parseApiOrigin", () => {
  it("defaults to the spike API when unset or blank", () => {
    for (const value of [undefined, "", "   "]) {
      expect(parseApiOrigin(value)).toEqual({ ok: true, origin: DEFAULT_API_ORIGIN });
    }
  });

  it("accepts an origin, with or without the slash", () => {
    expect(parseApiOrigin("http://127.0.0.1:4200")).toEqual({
      ok: true,
      origin: "http://127.0.0.1:4200",
    });
    expect(parseApiOrigin("https://api.internal/")).toEqual({
      ok: true,
      origin: "https://api.internal",
    });
  });

  it("refuses anything that is not an http(s) origin", () => {
    for (const value of [
      "127.0.0.1:4100",
      "ftp://127.0.0.1",
      "http://127.0.0.1:4100/api/v1",
      "http://127.0.0.1:4100/?x=1",
      "http://127.0.0.1:4100/#a",
      "nonsense",
    ]) {
      expect(parseApiOrigin(value), value).toEqual({
        ok: false,
        message: "API_INTERNAL_URL must be an origin such as http://127.0.0.1:4100.",
      });
    }
  });
});

describe("loadMe", () => {
  it("is misconfigured, and asks nothing, when API_INTERNAL_URL is wrong", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(200, USER));
    const state = await loadMe("http://127.0.0.1:4100/api", "a=b", { fetchImpl });
    expect(state).toEqual({
      kind: "misconfigured",
      message: "API_INTERNAL_URL must be an origin such as http://127.0.0.1:4100.",
    });
    expect(calls).toHaveLength(0);
  });

  it("asks the default API when the variable is unset, with the cookie it was given", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(401, { code: "UNAUTHENTICATED" }));
    const state = await loadMe(undefined, "a=b", { fetchImpl });
    expect(state).toEqual({ kind: "rejected", status: 401, code: "UNAUTHENTICATED" });
    expect(calls[0]?.url).toBe(`${DEFAULT_API_ORIGIN}/api/v1/me`);
    expect(sentHeaders(calls[0])["cookie"]).toBe("a=b");
  });
});
