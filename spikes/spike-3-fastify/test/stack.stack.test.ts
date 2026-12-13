// Spike 3D (T0b.4): scenarios 4 and 5 against the REAL stack. Caddy is the only thing this file talks to:
//   browser (this file) --> Caddy --> /api/*  --> the spike API   (pnpm --filter @parity/spike-3 stack:serve)
//                                 \-> the rest --> the spike Next app (pnpm --filter @parity/spike-3-next dev)
//                                                   \-> forwards the `cookie` header to the API
// It skips itself unless SPIKE_3D_STACK_URL is set (for example http://localhost:8081), so `pnpm test`
// and CI never need Docker. Run it with `pnpm --filter @parity/spike-3 test:stack`; docs/SETUP.md ("3D")
// has the steps to bring the stack up first.
//
// A script is not a browser. Preflights, the cookie jar's UI and the console are checked by hand
// (docs/SETUP.md, "3D", the browser steps), and RESULT.md says which claims rest on which.
//
// Lines that start with `[3D observation]` are RECORD-ONLY: they write down what the stack did, they
// do not pass or fail it. Copy them into RESULT.md.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parseStackUrl } from "../src/stack-env.js";
import { tamperCookie } from "./cookie-jar.js";
import { createBrowser, readPageState, type BrowserResponse } from "./stack-client.js";

const SESSION_COOKIE = "better-auth.session_token";
const PASSWORD = "correct horse battery";

const stack = parseStackUrl(process.env["SPIKE_3D_STACK_URL"]);
if (!stack.ok && stack.reason === "not_an_origin") {
  throw new Error("SPIKE_3D_STACK_URL must be a bare origin such as http://localhost:8081.");
}
const origin = stack.ok ? stack.origin : undefined;

/** A new user per run, so a rerun needs no `stack:prepare`. The database is the throwaway one. */
function newUser(label: string) {
  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    name: `Spike 3D ${label}`,
    email: `spike3d-${label}-${unique}@example.com`,
    password: PASSWORD,
  };
}

function observe(line: string): void {
  console.info(`[3D observation] ${line}`);
}

function stateOf(response: BrowserResponse): Readonly<Record<string, string>> {
  const state = readPageState(response.text);
  if (state === null) {
    throw new Error(
      `not the spike page (status ${response.status}): ${response.text.slice(0, 200)}`,
    );
  }
  return state;
}

function jsonOf(response: BrowserResponse): unknown {
  return JSON.parse(response.text) as unknown;
}

const PAGE = { headers: { accept: "text/html" } } as const;

describe.skipIf(origin === undefined)(
  "Spike 3D: Caddy in front, Next forwards the cookie (scenarios 4 and 5)",
  () => {
    // The first request to a page compiles it under `next dev`, which can take a while.
    vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

    const base = origin ?? "http://stack-url-not-set.invalid";
    const browser = createBrowser(base);
    const user = newUser("main");
    let signUp: BrowserResponse;
    /** The `Cookie` header a browser holds after signing in. */
    let sessionCookie = "";

    beforeAll(async () => {
      const warm = await browser.get("/", { ...PAGE, cookie: null });
      expect(warm.status, "the page through Caddy; is the spike Next app running?").toBe(200);
      signUp = await browser.post("/api/auth/sign-up/email", user);
      expect(signUp.status, `sign-up through Caddy: ${signUp.text.slice(0, 200)}`).toBe(200);
      sessionCookie = browser.jar.header() ?? "";
      expect(sessionCookie).toContain(`${SESSION_COOKIE}=`);
    });

    describe("scenario 4: single origin", () => {
      it("sends /api/* to the API and everything else to Next, on the one origin", async () => {
        const page = await browser.get("/", { ...PAGE, cookie: null });
        expect(page.status).toBe(200);
        expect(page.headers.get("content-type")).toMatch(/^text\/html/);
        expect(readPageState(page.text), "the HTML is the spike Next page").not.toBeNull();

        const api = await browser.get("/api/v1/me", { cookie: null });
        expect(api.headers.get("content-type")).toMatch(/^application\/json/);
        // Fastify's own answer. If Caddy had sent /api/* to Next, this would be an HTML 404.
        expect(jsonOf(api)).toEqual({ code: "UNAUTHENTICATED" });
      });

      it("issues the session cookie as a first-party cookie: host-only, HttpOnly, SameSite=Lax, Path=/", () => {
        const cookie = signUp.setCookies.find((candidate) => candidate.name === SESSION_COOKIE);
        expect(cookie, "the session cookie in the sign-up response").toBeDefined();
        expect(cookie).toMatchObject({
          domain: null, // no Domain attribute: the browser keeps it for this exact host only
          path: "/",
          httpOnly: true,
          sameSite: "Lax",
        });
        expect(cookie?.maxAge ?? 0).toBeGreaterThan(0);
        // On plain http the cookie is not Secure. Behind TLS it must be: that is T0b.6 (scenario 9).
        expect(cookie?.secure).toBe(base.startsWith("https:"));
        observe(`session cookie attributes: ${JSON.stringify({ ...cookie, value: "<redacted>" })}`);
      });

      it("sends the same cookie with the page request and the API request", async () => {
        const api = await browser.get("/api/v1/me");
        expect(api.status).toBe(200);
        const page = await browser.get("/", PAGE);
        expect(stateOf(page)).toMatchObject({ kind: "signed_in", email: user.email });
      });

      it("answers no response with a CORS header, and a preflight-shaped request gets none either", async () => {
        const preflight = await browser.request("OPTIONS", "/api/v1/me", undefined, {
          cookie: null,
          headers: {
            origin: "http://localhost:3999",
            "access-control-request-method": "GET",
          },
        });
        observe(`OPTIONS /api/v1/me answered ${preflight.status}`);

        for (const response of browser.seen()) {
          const cors = [...response.headers.keys()].filter((name) =>
            name.toLowerCase().startsWith("access-control-"),
          );
          expect(cors, `status ${response.status}`).toEqual([]);
        }
      });
    });

    describe("scenario 5: a Next server component forwards the cookie to /api/v1/me", () => {
      it("rejects an anonymous call to the API itself: a 401 with a code, as JSON, not a redirect", async () => {
        const response = await browser.get("/api/v1/me", { cookie: null });
        expect(response.status).toBe(401);
        expect(response.headers.get("location")).toBeNull();
        expect(response.headers.get("content-type")).toMatch(/^application\/json/);
        expect(jsonOf(response)).toEqual({ code: "UNAUTHENTICATED" });
      });

      it("shows an anonymous visitor the API's rejection, and does not redirect", async () => {
        const page = await browser.get("/", { ...PAGE, cookie: null });
        expect(page.status).toBe(200);
        expect(page.headers.get("location")).toBeNull();
        expect(stateOf(page)).toEqual({ kind: "rejected", status: "401", code: "UNAUTHENTICATED" });
      });

      it("renders the user when the browser's cookie is forwarded, and it is the user the API reports", async () => {
        const page = await browser.get("/", PAGE);
        const api = await browser.get("/api/v1/me");
        expect(api.status).toBe(200);
        expect(jsonOf(api)).toEqual({
          id: expect.any(String),
          name: user.name,
          email: user.email,
          role: "VIEWER",
        });
        expect(stateOf(page)).toEqual({
          kind: "signed_in",
          name: user.name,
          email: user.email,
          role: "VIEWER",
        });
      });

      it("rejects a tampered cookie at the API, which Next cannot tell from a real one", async () => {
        const forged = tamperCookie(sessionCookie, SESSION_COOKIE);
        expect(forged).not.toBe(sessionCookie);

        const api = await browser.get("/api/v1/me", { cookie: forged });
        expect(api.status).toBe(401);
        expect(jsonOf(api)).toEqual({ code: "UNAUTHENTICATED" });

        // The page forwards the forged cookie as it is. Only the API can check the signature, so
        // "rejected" here is the API's decision.
        const page = await browser.get("/", { ...PAGE, cookie: forged });
        expect(stateOf(page)).toEqual({ kind: "rejected", status: "401", code: "UNAUTHENTICATED" });
      });

      it("rejects a cookie after sign-out, through the proxy: logout is server-side", async () => {
        const other = createBrowser(base);
        const second = newUser("signout");
        expect((await other.post("/api/auth/sign-up/email", second)).status).toBe(200);
        const old = other.jar.header() ?? "";
        expect(old).toContain(`${SESSION_COOKIE}=`);
        expect((await other.get("/api/v1/me")).status).toBe(200);

        const out = await other.post("/api/auth/sign-out", {});
        expect(out.status).toBe(200);
        expect(other.jar.get(SESSION_COOKIE), "the browser's cookie was cleared").toBeUndefined();

        // A copy of the old cookie, which is what a thief or a second tab would still hold.
        const api = await other.get("/api/v1/me", { cookie: old });
        expect(api.status).toBe(401);
        const page = await other.get("/", { ...PAGE, cookie: old });
        expect(stateOf(page)).toEqual({ kind: "rejected", status: "401", code: "UNAUTHENTICATED" });
      });

      it("never puts the cookie or the session token on the page or in /api/v1/me", async () => {
        const value = (sessionCookie.split("; ")[0] ?? "").replace(/^[^=]*=/, "");
        const decoded = decodeURIComponent(value);
        const token = decoded.split(".")[0] ?? "";
        expect(token.length).toBeGreaterThan(10);

        const page = await browser.get("/", PAGE);
        const api = await browser.get("/api/v1/me");
        for (const secret of [value, decoded, token]) {
          expect(page.text).not.toContain(secret);
          expect(api.text).not.toContain(secret);
        }
        expect(Object.keys(jsonOf(api) as Record<string, unknown>).sort()).toEqual([
          "email",
          "id",
          "name",
          "role",
        ]);
      });
    });

    describe("carried over from 3B and 3C (record-only)", () => {
      it("records what Better Auth does with a foreign Origin through the real server (3B, still open)", async () => {
        const response = await browser.post(
          "/api/auth/sign-in/email",
          { email: user.email, password: PASSWORD },
          { cookie: null, headers: { origin: "http://evil.example" } },
        );
        const issued = [...response.headers.getSetCookie()].some((header) =>
          header.startsWith(`${SESSION_COOKIE}=`),
        );
        observe(
          `sign-in with Origin http://evil.example and the right password: status ${response.status}, session cookie issued: ${issued}`,
        );
        // Not an assertion about the library: a status of some kind came back.
        expect(response.status).toBeGreaterThanOrEqual(200);
      });

      it("records what the API sees of a request that came through Caddy (3C: the client address)", async () => {
        const response = await browser.get("/api/v1/spike/proxy-info");
        expect(response.status).toBe(200);
        const info = jsonOf(response) as Record<string, unknown>;
        observe(`proxy-info through Caddy: ${JSON.stringify(info)}`);
        expect(typeof info["ip"]).toBe("string");
      });
    });
  },
);
