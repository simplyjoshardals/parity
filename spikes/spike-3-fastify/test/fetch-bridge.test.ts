import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { sendFetchResponse, toFetchRequest } from "../src/fetch-bridge.js";

const ORIGIN = "http://localhost:4000";

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** A route that answers with what the Fetch request looks like after toFetchRequest. */
function echoApp(): FastifyInstance {
  const instance = Fastify();
  instance.all("/api/auth/*", async (request) => {
    const fetchRequest = toFetchRequest(request, ORIGIN);
    return {
      method: fetchRequest.method,
      url: fetchRequest.url,
      headers: Object.fromEntries(fetchRequest.headers),
      body: fetchRequest.body === null ? null : await fetchRequest.text(),
    };
  });
  return instance;
}

describe("toFetchRequest", () => {
  it("builds the URL from the configured origin and ignores the Host header", async () => {
    app = echoApp();
    const response = await app.inject({
      method: "GET",
      url: "/api/auth/get-session?disableCookieCache=true",
      headers: { host: "evil.example" },
    });
    const echoed = response.json<{ url: string }>();
    expect(echoed.url).toBe(`${ORIGIN}/api/auth/get-session?disableCookieCache=true`);
  });

  it("cannot be steered to another host by a protocol-relative path", async () => {
    app = echoApp();
    // Fastify's router sees "//evil.example/x" as its own path and answers 404. The bridge never
    // runs, which is what we want, and a request that does reach it keeps the configured origin.
    const response = await app.inject({ method: "GET", url: "//evil.example/api/auth/x" });
    expect(response.statusCode).toBe(404);
  });

  it("copies the headers, including cookie and origin", async () => {
    app = echoApp();
    const response = await app.inject({
      method: "GET",
      url: "/api/auth/get-session",
      headers: { cookie: "a=1; b=2", origin: ORIGIN, "user-agent": "spike-test" },
    });
    const echoed = response.json<{ headers: Record<string, string> }>();
    expect(echoed.headers["cookie"]).toBe("a=1; b=2");
    expect(echoed.headers["origin"]).toBe(ORIGIN);
    expect(echoed.headers["user-agent"]).toBe("spike-test");
  });

  it("sends no body for GET", async () => {
    app = echoApp();
    const response = await app.inject({ method: "GET", url: "/api/auth/get-session" });
    expect(response.json<{ body: string | null }>().body).toBeNull();
  });

  it("re-serialises a parsed JSON body and drops the stale content-length", async () => {
    app = echoApp();
    // Whitespace the parser throws away: the original length (46) is not the new length.
    const original = '{ "email" : "a@example.com" ,  "password" : "pw" }';
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { "content-type": "application/json" },
      payload: original,
    });
    const echoed = response.json<{
      method: string;
      headers: Record<string, string>;
      body: string;
    }>();
    expect(echoed.method).toBe("POST");
    expect(echoed.body).toBe('{"email":"a@example.com","password":"pw"}');
    expect(echoed.body).not.toBe(original);
    expect(echoed.headers["content-length"]).toBeUndefined();
    expect(echoed.headers["content-type"]).toBe("application/json");
  });

  it("sends no body for a POST with no body", async () => {
    app = echoApp();
    const response = await app.inject({ method: "POST", url: "/api/auth/sign-out" });
    expect(response.json<{ body: string | null }>().body).toBeNull();
  });
});

describe("sendFetchResponse", () => {
  function replyApp(build: () => Response): FastifyInstance {
    const instance = Fastify();
    instance.get("/r", async (_request, reply) => sendFetchResponse(reply, build()));
    return instance;
  }

  it("forwards every Set-Cookie, not just the last one", async () => {
    app = replyApp(() => {
      const headers = new Headers({ "content-type": "application/json" });
      headers.append("set-cookie", "session=abc; Path=/; HttpOnly; SameSite=Lax");
      headers.append("set-cookie", "cache=xyz; Path=/; Max-Age=300");
      headers.append("set-cookie", "old=; Path=/; Max-Age=0");
      return new Response('{"ok":true}', { status: 200, headers });
    });
    const response = await app.inject({ method: "GET", url: "/r" });
    expect(response.headers["set-cookie"]).toEqual([
      "session=abc; Path=/; HttpOnly; SameSite=Lax",
      "cache=xyz; Path=/; Max-Age=300",
      "old=; Path=/; Max-Age=0",
    ]);
    expect(response.json()).toEqual({ ok: true });
  });

  it("keeps the status, the content type and the exact body bytes", async () => {
    const bytes = new Uint8Array([0xc3, 0xa9, 0x00, 0xff, 0x7b]);
    app = replyApp(
      () =>
        new Response(bytes, {
          status: 201,
          headers: { "content-type": "application/octet-stream" },
        }),
    );
    const response = await app.inject({ method: "GET", url: "/r" });
    expect(response.statusCode).toBe(201);
    expect(response.headers["content-type"]).toBe("application/octet-stream");
    expect([...response.rawPayload]).toEqual([...bytes]);
  });

  it("keeps a redirect and its Location header, with an empty body", async () => {
    app = replyApp(
      () =>
        new Response(null, { status: 302, headers: { location: "http://localhost:4000/done" } }),
    );
    const response = await app.inject({ method: "GET", url: "/r" });
    expect(response.statusCode).toBe(302);
    expect(response.headers["location"]).toBe("http://localhost:4000/done");
    expect(response.body).toBe("");
  });

  it("does not copy a stale content-length from the Fetch response", async () => {
    app = replyApp(
      () => new Response("hello", { status: 200, headers: { "content-length": "999" } }),
    );
    const response = await app.inject({ method: "GET", url: "/r" });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-length"]).toBe("5");
    expect(response.body).toBe("hello");
  });
});
