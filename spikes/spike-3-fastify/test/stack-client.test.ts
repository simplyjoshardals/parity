// The client the stack test relies on is itself checked here, against a real loopback server (an
// ephemeral port, no Docker, no Caddy), because a wrong client would make scenarios 4 and 5 pass or
// fail for reasons that have nothing to do with the stack.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createBrowser } from "./stack-client.js";

type Seen = {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly headers: IncomingMessage["headers"];
};

describe("createBrowser", () => {
  let server: Server;
  let origin: string;
  let requests: Seen[] = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      requests.push({ method: request.method, url: request.url, headers: request.headers });
      switch (request.url) {
        case "/set":
          response.setHeader("set-cookie", [
            "session=tok; Path=/; HttpOnly; SameSite=Lax",
            "other=two; Path=/",
          ]);
          response.end("set");
          return;
        case "/clear":
          response.setHeader("set-cookie", ["session=; Max-Age=0; Path=/"]);
          response.end("cleared");
          return;
        case "/redirect":
          response.writeHead(302, { location: "/set" });
          response.end();
          return;
        default:
          response.setHeader("content-type", "application/json");
          response.end("{}");
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    requests = [];
  });

  const last = (): Seen => {
    const request = requests.at(-1);
    if (request === undefined) throw new Error("the server saw no request");
    return request;
  };

  it("stores what Set-Cookie says and sends every cookie back", async () => {
    const browser = createBrowser(origin);
    const first = await browser.get("/set");
    expect(first.setCookies.map((cookie) => cookie.name)).toEqual(["session", "other"]);
    expect(first.setCookies[0]).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/" });

    await browser.get("/anything");
    expect(last().headers["cookie"]).toBe("session=tok; other=two");
  });

  it("forgets a cookie the server clears", async () => {
    const browser = createBrowser(origin);
    await browser.get("/set");
    await browser.get("/clear");
    await browser.get("/anything");
    expect(last().headers["cookie"]).toBe("other=two");
  });

  it("sends no Cookie header before there is a cookie", async () => {
    const browser = createBrowser(origin);
    await browser.get("/anything");
    expect(last().headers["cookie"]).toBeUndefined();
  });

  it("does not follow a redirect: the 302 is the answer, and the target is never requested", async () => {
    const browser = createBrowser(origin);
    const response = await browser.get("/redirect");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/set");
    expect(requests.map((request) => request.url)).toEqual(["/redirect"]);
  });

  it("sends Origin on a POST, as a browser does, and not on a GET", async () => {
    const browser = createBrowser(origin);
    await browser.get("/anything");
    expect(last().headers["origin"]).toBeUndefined();
    await browser.post("/anything", { a: 1 });
    expect(last().headers["origin"]).toBe(origin);
    expect(last().headers["content-type"]).toBe("application/json");
  });

  it("lets a test send a different Origin, to probe what the server does with a foreign one", async () => {
    const browser = createBrowser(origin);
    await browser.post("/anything", {}, { headers: { origin: "http://evil.example" } });
    expect(last().headers["origin"]).toBe("http://evil.example");
  });

  it("sends exactly the cookie a test gives it, or none, and leaves the jar alone", async () => {
    const browser = createBrowser(origin);
    await browser.get("/set");

    await browser.get("/anything", { cookie: "session=forged" });
    expect(last().headers["cookie"]).toBe("session=forged");

    await browser.get("/anything", { cookie: null });
    expect(last().headers["cookie"]).toBeUndefined();

    // A response to an overriding request must not change the jar: /clear would drop `session`.
    await browser.get("/clear", { cookie: "session=forged" });
    expect(browser.jar.get("session")).toBe("tok");
    await browser.get("/anything");
    expect(last().headers["cookie"]).toBe("session=tok; other=two");
  });

  it("records every response, oldest first, with its status, headers and body", async () => {
    const browser = createBrowser(origin);
    await browser.get("/set");
    await browser.get("/redirect");
    const seen = browser.seen();
    expect(seen.map((response) => response.status)).toEqual([200, 302]);
    expect(seen[0]?.text).toBe("set");
    expect(seen[1]?.headers.get("location")).toBe("/set");
  });

  it("refuses a path that does not start with a slash, so it cannot build another host", async () => {
    const browser = createBrowser(origin);
    await expect(browser.get("@evil.example/")).rejects.toThrow(/starts with \//);
    await expect(browser.get("")).rejects.toThrow(/starts with \//);
    expect(requests).toHaveLength(0);
  });
});
