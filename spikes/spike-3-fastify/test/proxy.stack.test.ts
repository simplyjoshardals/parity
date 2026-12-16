// Spike 3F (T0b.6): scenario 9 against the REAL proxy. This file talks to Caddy and nothing else:
//   this file --https--> Caddy (TLS ends here, local CA) --http--> the 3D API (pnpm --filter @parity/spike-3 stack:serve)
// The API must be started for it with the proxy named and the limiter on:
//   SPIKE_3D_PUBLIC_ORIGIN=https://localhost:8443  SPIKE_3F_TRUST_PROXY=<Caddy as the API sees it>
//   SPIKE_3F_LOGIN_LIMIT=on
// (docs/SETUP.md, "3F", has the steps, including how to find the address and how to fetch Caddy's CA).
//
// It skips itself unless SPIKE_3F_TLS_URL is set (for example https://localhost:8443), so `pnpm test`
// and CI never need Docker. Run it with `pnpm --filter @parity/spike-3 test:proxy`.
//
// Honest limits. Every request here comes from one machine, so Caddy sees ONE client address for all of
// them (on Docker Desktop it is the bridge gateway, not your LAN address). This file can show that the
// API reads the address Caddy saw and ignores what the client claims. It cannot show the real client
// address of a person on the internet: that needs the hosted proxy (T0b.13) and is recorded as not
// proven. Different clients getting different buckets is proved in trust-proxy.test.ts, by hand-made
// requests. A real browser's handling of a `__Secure-` cookie is checked by hand (SETUP.md, "3F").
//
// Lines that start with `[3F observation]` are RECORD-ONLY. Copy them into RESULT.md.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { sessionCookieName } from "../src/auth.js";
import { parseStackUrl } from "../src/stack-env.js";
import { createBrowser, type Browser, type BrowserResponse } from "./stack-client.js";
import { createTlsFetch, readCertificate } from "./tls-fetch.js";

const PASSWORD = "correct horse battery";
/** The login limiter's strict budget is 5 per minute (DEFAULT_AUTH_RATE_LIMIT), and its window is a minute. */
const WAIT_LIMIT_MS = 70_000;

const stack = parseStackUrl(process.env["SPIKE_3F_TLS_URL"]);
if (!stack.ok && stack.reason === "not_an_origin") {
  throw new Error("SPIKE_3F_TLS_URL must be a bare origin such as https://localhost:8443.");
}
if (stack.ok && !stack.origin.startsWith("https://")) {
  throw new Error("SPIKE_3F_TLS_URL must be https: this file is about TLS termination.");
}
const origin = stack.ok ? stack.origin : undefined;

function observe(line: string): void {
  console.info(`[3F observation] ${line}`);
}

type ProxyInfoJson = {
  readonly ip: string;
  readonly peer: string | null;
  readonly trustProxy: "off" | "named";
  readonly forwardedFor: string | null;
  readonly forwardedProto: string | null;
  readonly forwardedHost: string | null;
  readonly host: string | null;
};

function proxyInfo(response: BrowserResponse): ProxyInfoJson {
  expect(response.status, `proxy-info: ${response.text.slice(0, 200)}`).toBe(200);
  return JSON.parse(response.text) as ProxyInfoJson;
}

const lastEntry = (list: string | null): string | null =>
  list === null ? null : (list.split(",").at(-1)?.trim() ?? null);

/** Signs up, and waits out the limiter if an earlier run left its budget used up. */
async function signUpWhenAllowed(
  browser: Browser,
  user: { name: string; email: string },
): Promise<BrowserResponse> {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  for (;;) {
    const response = await browser.post("/api/auth/sign-up/email", { ...user, password: PASSWORD });
    if (response.status !== 429 || Date.now() > deadline) return response;
    const wait = Math.min(Number(response.headers.get("retry-after") ?? "5") + 1, 15);
    observe(`the limiter is still holding an earlier run's budget: waiting ${wait} s`);
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
  }
}

describe.skipIf(origin === undefined)(
  "Spike 3F: TLS at Caddy, a named proxy, the login limiter (scenario 9)",
  () => {
    vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

    const base = origin ?? "https://stack-url-not-set.invalid";
    const caFile = process.env["SPIKE_3F_CA_FILE"]?.trim() ?? "";
    const certificate = readCertificate(caFile);
    let browser: Browser;
    let signUp: BrowserResponse;
    const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const user = { name: "Spike 3F", email: `spike3f-${unique}@example.com` };

    beforeAll(async () => {
      expect(
        certificate.ok ? "" : certificate.reason,
        "SPIKE_3F_CA_FILE: the path of Caddy's local CA certificate (SETUP.md, 3F, step 4)",
      ).toBe("");
      browser = createBrowser(base, certificate.ok ? createTlsFetch(certificate.pem) : fetch);
      signUp = await signUpWhenAllowed(browser, user);
      expect(signUp.status, `sign-up through Caddy over https: ${signUp.text.slice(0, 200)}`).toBe(
        200,
      );
    });

    it("issues a Secure, HttpOnly, host-only session cookie, named with the __Secure- prefix", () => {
      const cookie = signUp.setCookies.find((item) => item.name.endsWith("session_token"));
      expect(cookie, "a session cookie on sign-up").toBeDefined();
      expect(cookie).toMatchObject({
        name: sessionCookieName(true),
        secure: true,
        httpOnly: true,
        sameSite: "Lax",
        path: "/",
        domain: null,
      });
      observe(`session cookie: ${cookie?.name}; Secure; HttpOnly; SameSite=Lax; Path=/; no Domain`);
    });

    it("accepts that cookie on the next request over https", async () => {
      const me = await browser.get("/api/v1/me");
      expect(me.status).toBe(200);
    });

    it("does not read the session from the unprefixed name: a client that guesses it is signed out", async () => {
      const held = new RegExp(`${sessionCookieName(true).replace(".", "\\.")}=([^;]+)`).exec(
        browser.jar.header() ?? "",
      );
      expect(held, "the session cookie in the jar").not.toBeNull();
      const renamed = `better-auth.session_token=${held?.[1] ?? ""}`;
      const me = await browser.get("/api/v1/me", { cookie: renamed });
      expect(me.status).toBe(401);
    });

    it("tells the API the connection was https and where the client came from", async () => {
      const info = proxyInfo(await browser.get("/api/v1/spike/proxy-info"));
      observe(
        `API sees: peer=${info.peer} ip=${info.ip} x-forwarded-for=${info.forwardedFor} ` +
          `x-forwarded-proto=${info.forwardedProto} x-forwarded-host=${info.forwardedHost} host=${info.host}`,
      );
      expect(info.forwardedProto).toBe("https");
      expect(info.forwardedHost).toBe(new URL(base).host);
      expect(
        info.trustProxy,
        `the API was started without a proxy named. Start stack:serve with SPIKE_3F_TRUST_PROXY=${info.peer ?? "<peer>"}`,
      ).toBe("named");
      const client = lastEntry(info.forwardedFor);
      expect(info.ip).toBe(client);
      if (info.peer === client) {
        // This test client is on the same machine as the proxy, and some Docker setups show the same
        // address for both. Then `request.ip` is right either way, and this run cannot tell the two apart.
        observe(
          `peer and client address are both ${client} here: this run cannot show request.ip moving off the peer`,
        );
      } else {
        observe(`request.ip (${info.ip}) is the client Caddy saw, not the peer (${info.peer})`);
      }
    });

    it("does not let a client choose its own address by sending X-Forwarded-For", async () => {
      const info = proxyInfo(
        await browser.get("/api/v1/spike/proxy-info", {
          headers: {
            "x-forwarded-for": "6.6.6.6",
            "x-forwarded-proto": "http",
            "x-forwarded-host": "evil.example",
          },
        }),
      );
      observe(
        `after the client sent x-forwarded-for: 6.6.6.6, -proto: http, -host: evil.example, the API sees ` +
          `x-forwarded-for=${info.forwardedFor} x-forwarded-proto=${info.forwardedProto} x-forwarded-host=${info.forwardedHost}`,
      );
      expect(info.ip).not.toBe("6.6.6.6");
      expect(info.ip).toBe(lastEntry(info.forwardedFor));
      observe(
        `Caddy ${info.forwardedFor?.includes("6.6.6.6") === true ? "APPENDS to" : "REPLACES"} a client's X-Forwarded-For`,
      );
    });

    it("trips the login limiter for a caller that rotates X-Forwarded-For, and answers RATE_LIMITED", async () => {
      // Sign-up already used one of the five strict requests. A caller who could escape the limit by
      // changing the header would never see a 429 in twelve tries, each with a new address.
      const statuses: number[] = [];
      let limited: BrowserResponse | undefined;
      for (let attempt = 1; attempt <= 12 && limited === undefined; attempt += 1) {
        const response = await browser.post(
          "/api/auth/sign-in/email",
          { email: "nobody@example.com", password: "wrong password here" },
          { cookie: null, headers: { "x-forwarded-for": `198.51.100.${attempt}` } },
        );
        statuses.push(response.status);
        if (response.status === 429) limited = response;
      }
      observe(`sign-in attempts with a new X-Forwarded-For each time: ${statuses.join(", ")}`);
      expect(
        limited,
        `no 429 in ${statuses.length} attempts: ${statuses.join(", ")}`,
      ).toBeDefined();
      expect(statuses.length).toBeLessThanOrEqual(5);
      expect(JSON.parse(limited?.text ?? "{}")).toMatchObject({ code: "RATE_LIMITED" });
      expect(Number(limited?.headers.get("retry-after"))).toBeGreaterThan(0);
    });
  },
);
