// Spike 3F (T0b.6): the capture endpoint refuses what it should. It is reachable from the internet while
// a tunnel is up and it writes files, so each limit here is a way a stranger could otherwise use it. The
// byte-for-byte storage of an accepted capture is in real-fixtures.synthetic.test.ts.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureBaseName } from "../src/capture-record.js";
import {
  createCaptureServer,
  describeCaptureEnvError,
  parseCaptureEnv,
  TOKEN_MIN_LENGTH,
} from "../src/capture-server.js";

const TOKEN = "test-token-0123456789-abcdef";

let dir: string;
let server: Server | undefined;
const lines: string[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "spike3f-capture-"));
  lines.length = 0;
});

afterEach(async () => {
  if (server !== undefined) await new Promise<void>((resolve) => server?.close(() => resolve()));
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function start(options: { maxBodyBytes?: number; maxFiles?: number } = {}): Promise<string> {
  const created = createCaptureServer({
    dir,
    token: TOKEN,
    port: 0,
    log: (line) => lines.push(line),
    ...options,
  });
  server = created;
  await new Promise<void>((resolve) => created.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(created.address() as AddressInfo).port}`;
}

const stored = (): string[] => readdirSync(dir).sort();

describe("what the endpoint will not accept", () => {
  it.each([
    ["no token", "/capture/paystack"],
    ["a wrong token", "/capture/paystack/not-the-token-0123456789"],
    ["a token that is a prefix of the real one", `/capture/paystack/${TOKEN.slice(0, -1)}`],
    ["a token with more on the end", `/capture/paystack/${TOKEN}x`],
    ["an unknown provider", `/capture/stripe/${TOKEN}`],
    ["a path that is not /capture", `/other/paystack/${TOKEN}`],
    ["extra path segments", `/capture/paystack/${TOKEN}/extra`],
    ["a path trying to leave the folder", `/capture/..%2F..%2Fetc/${TOKEN}`],
  ])("answers 404 for %s, and stores nothing", async (_label, path) => {
    const base = await start();
    const response = await fetch(`${base}${path}`, { method: "POST", body: "{}" });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ code: "NOT_FOUND" });
    expect(stored()).toEqual([]);
  });

  it("answers 405 to anything but POST on a good path", async () => {
    const base = await start();
    const response = await fetch(`${base}/capture/paystack/${TOKEN}`);
    expect(response.status).toBe(405);
    expect(stored()).toEqual([]);
  });

  it("ignores a query string, which a provider may append to the URL it was given", async () => {
    const base = await start();
    const response = await fetch(`${base}/capture/flutterwave/${TOKEN}?from=dashboard`, {
      method: "POST",
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(stored()).toHaveLength(2);
  });

  it("answers 413 for a body over the limit, declared or not, and stores nothing", async () => {
    const base = await start({ maxBodyBytes: 100 });
    const declared = await fetch(`${base}/capture/paystack/${TOKEN}`, {
      method: "POST",
      body: Buffer.alloc(101, 0x61),
    });
    expect(declared.status).toBe(413);

    // No Content-Length: a stream of chunks.
    const chunked = await fetch(`${base}/capture/paystack/${TOKEN}`, {
      method: "POST",
      duplex: "half",
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          for (let index = 0; index < 5; index += 1) controller.enqueue(Buffer.alloc(30, 0x62));
          controller.close();
        },
      }),
    } as RequestInit);
    expect(chunked.status).toBe(413);
    expect(stored()).toEqual([]);
  });

  it("accepts a body of exactly the limit", async () => {
    const base = await start({ maxBodyBytes: 100 });
    const response = await fetch(`${base}/capture/paystack/${TOKEN}`, {
      method: "POST",
      body: Buffer.alloc(100, 0x61),
    });
    expect(response.status).toBe(200);
  });

  it("stops at the file cap, counting captures that were already there, and says so", async () => {
    const base = await start({ maxFiles: 2 });
    const post = () => fetch(`${base}/capture/paystack/${TOKEN}`, { method: "POST", body: "{}" });
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(503);
    expect(stored().filter((name) => name.endsWith(".meta"))).toHaveLength(2);
    expect(lines.some((line) => line.includes("2 captures are already stored"))).toBe(true);

    // A restart sees what is on disk.
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    const again = await start({ maxFiles: 2 });
    const response = await fetch(`${again}/capture/paystack/${TOKEN}`, {
      method: "POST",
      body: "{}",
    });
    expect(response.status).toBe(503);
  });

  it("never writes a body, a signature or the token to its log", async () => {
    const base = await start();
    await fetch(`${base}/capture/paystack/${TOKEN}`, {
      method: "POST",
      headers: { "paystack-signature": "t=1,v1=secret-looking-value" },
      body: '{"card":"4084084084084081"}',
    });
    expect(lines.join("\n")).not.toContain("4084084084084081");
    expect(lines.join("\n")).not.toContain("secret-looking-value");
    expect(lines.join("\n")).not.toContain(TOKEN);
    expect(lines.join("\n")).toContain("paystack-signature");
  });
});

describe("creating the server", () => {
  it.each([
    "",
    "short",
    "has spaces in it 0123456789",
    "has/slash/0123456789ab",
    "ünïcode-0123456789abc",
  ])("refuses the token %j", (token) => {
    expect(() => createCaptureServer({ dir: tmpdir(), token, port: 0 })).toThrow(/token/);
  });
});

describe("captureBaseName", () => {
  it("is made of the provider, the time and a counter, in a form that sorts by time", () => {
    const at = new Date("2026-12-16T09:15:00.123Z");
    expect(captureBaseName("paystack", at, 7)).toBe("paystack-20261216T091500123Z-007");
    expect(
      captureBaseName("paystack", at, 7) <
        captureBaseName("paystack", new Date(at.getTime() + 1), 7),
    ).toBe(true);
  });
});

describe("parseCaptureEnv", () => {
  it("needs a token, and defaults the port", () => {
    expect(parseCaptureEnv({})).toEqual({ ok: false, errors: [{ kind: "missing_token" }] });
    expect(parseCaptureEnv({ SPIKE_3F_CAPTURE_TOKEN: TOKEN })).toEqual({
      ok: true,
      token: TOKEN,
      port: 4300,
      host: "127.0.0.1",
    });
  });

  it("always listens on loopback, whatever else is set", () => {
    const result = parseCaptureEnv({
      SPIKE_3F_CAPTURE_TOKEN: TOKEN,
      SPIKE_3F_CAPTURE_PORT: "4400",
      HOST: "0.0.0.0",
    });
    expect(result).toMatchObject({ ok: true, port: 4400, host: "127.0.0.1" });
  });

  it.each(["0", "65536", "-1", "80.5", "abc", "1e3", "99999"])("refuses the port %j", (port) => {
    expect(parseCaptureEnv({ SPIKE_3F_CAPTURE_TOKEN: TOKEN, SPIKE_3F_CAPTURE_PORT: port })).toEqual(
      {
        ok: false,
        errors: [{ kind: "bad_port" }],
      },
    );
  });

  it("refuses a weak token without printing it", () => {
    const result = parseCaptureEnv({ SPIKE_3F_CAPTURE_TOKEN: "short" });
    expect(result).toEqual({ ok: false, errors: [{ kind: "bad_token" }] });
    for (const error of result.ok ? [] : result.errors) {
      expect(describeCaptureEnvError(error)).not.toContain("short");
    }
    expect(describeCaptureEnvError({ kind: "bad_token" })).toContain(String(TOKEN_MIN_LENGTH));
  });
});
