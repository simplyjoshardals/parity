import fp from "fastify-plugin";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { Writable } from "node:stream";
import { createInMemoryEventStore } from "../src/event-store.js";
import { paystackWebhookPlugin } from "../src/webhook-plugin.js";
import { buildTestApp } from "./build-app.js";
import type { TestApp } from "./build-app.js";
import {
  hmacHex,
  LEGACY_SECRET_KEY,
  NOW_SECONDS,
  RAW_BODY,
  SECRET_CURRENT,
  SECRET_OLD,
  signedHeader,
} from "./fixtures.js";

const URL = "/api/webhooks/paystack";
const JSON_TYPE = { "content-type": "application/json" };
const REJECTED = { code: "WEBHOOK_SIGNATURE_INVALID" };

let current: TestApp | undefined;
afterEach(async () => {
  await current?.app.close();
  current = undefined;
});

function start(options: Parameters<typeof buildTestApp>[0] = {}): TestApp {
  current = buildTestApp(options);
  return current;
}

function deliver(
  { app }: TestApp,
  body: string | Buffer | Readable,
  headers: Record<string, string>,
) {
  return app.inject({
    method: "POST",
    url: URL,
    headers: { ...JSON_TYPE, ...headers },
    payload: body,
  });
}

const sign = (body: string | Buffer, t = NOW_SECONDS, secret = SECRET_CURRENT): string =>
  signedHeader({ secret, body, t });

describe("scenario 1: raw-body HMAC", () => {
  it("accepts a valid signature, answers 200 {} and stores the event once", async () => {
    const t = start();
    const res = await deliver(t, RAW_BODY, { "paystack-signature": sign(RAW_BODY) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({});
    expect(t.store.events()).toHaveLength(1);
    expect(t.store.events()[0]?.rawBody.toString()).toBe(RAW_BODY); // stored byte for byte
  });

  it("rejects one changed byte, with the signature of the original", async () => {
    const t = start();
    const changed = RAW_BODY.replace("50000", "50001");
    const res = await deliver(t, changed, { "paystack-signature": sign(RAW_BODY) });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual(REJECTED);
    expect(t.store.events()).toHaveLength(0);
  });

  it("rejects a timestamp 301 seconds old and accepts one 300 seconds old", async () => {
    const t = start();
    const stale = await deliver(t, RAW_BODY, {
      "paystack-signature": sign(RAW_BODY, NOW_SECONDS - 301),
    });
    expect(stale.statusCode).toBe(401);
    const edge = await deliver(t, RAW_BODY, {
      "paystack-signature": sign(RAW_BODY, NOW_SECONDS - 300),
    });
    expect(edge.statusCode).toBe(200);
  });

  it("accepts two v1 entries when either matches (a rotation overlap)", async () => {
    const t = start({ secrets: [SECRET_OLD, SECRET_CURRENT] });
    const old = hmacHex(SECRET_OLD, RAW_BODY, `${NOW_SECONDS}.`);
    const current = hmacHex(SECRET_CURRENT, RAW_BODY, `${NOW_SECONDS}.`);
    const both = `t=${NOW_SECONDS},v1=old:${old},v1=new:${current}`;
    expect((await deliver(t, RAW_BODY, { "paystack-signature": both })).statusCode).toBe(200);

    // After the old secret is revoked and removed from the list, the same header still passes
    // through its second entry, and a delivery signed only by the old secret stops passing.
    const afterRevoke = start({ secrets: [SECRET_CURRENT] });
    expect((await deliver(afterRevoke, RAW_BODY, { "paystack-signature": both })).statusCode).toBe(
      200,
    );
    const onlyOld = `t=${NOW_SECONDS},v1=old:${old}`;
    expect(
      (await deliver(afterRevoke, RAW_BODY, { "paystack-signature": onlyOld })).statusCode,
    ).toBe(401);
  });

  it("rejects a re-serialised body, and shows why hashing parsed JSON is wrong", async () => {
    const t = start();
    const reserialised = JSON.stringify(JSON.parse(RAW_BODY));
    expect(reserialised).not.toBe(RAW_BODY); // the bytes differ: spacing, `1.50` and `\u00e9`
    expect(reserialised).toContain('"fees":1.5,');

    // The classic bug: a verifier that hashes JSON.stringify(parsed) gets a different MAC.
    expect(hmacHex(SECRET_CURRENT, reserialised, `${NOW_SECONDS}.`)).not.toBe(
      hmacHex(SECRET_CURRENT, RAW_BODY, `${NOW_SECONDS}.`),
    );

    const res = await deliver(t, reserialised, { "paystack-signature": sign(RAW_BODY) });
    expect(res.statusCode).toBe(401);
  });

  it("keeps parsing JSON on every other route, whatever the registration order", async () => {
    for (const echo of ["before", "after"] as const) {
      const t = start({ echo });
      const ok = await t.app.inject({
        method: "POST",
        url: "/echo",
        headers: JSON_TYPE,
        payload: { hello: "world" },
      });
      expect(ok.json()).toEqual({ parsed: true, body: { hello: "world" } });

      const bad = await t.app.inject({
        method: "POST",
        url: "/echo",
        headers: JSON_TYPE,
        payload: "{nope",
      });
      expect(bad.statusCode).toBe(400);
      await t.app.close();
    }
    current = undefined;
  });

  it("NEGATIVE CONTROL: wrapped in fastify-plugin, the Buffer parser leaks into other routes", async () => {
    const t = start({
      plugin: fp(paystackWebhookPlugin, { name: "leaky-webhook" }),
      echo: "after",
    });
    const res = await t.app.inject({
      method: "POST",
      url: "/echo",
      headers: JSON_TYPE,
      payload: { hello: "world" },
    });
    expect(res.json()).toEqual({ parsed: false, body: null }); // the route now gets raw bytes
  });

  describe("size limit", () => {
    const limit = 1024;
    const big = JSON.stringify({ filler: "x".repeat(limit * 2) });

    it("answers 413 before looking at the signature, even a valid one", async () => {
      const t = start({ bodyLimitBytes: limit });
      const res = await deliver(t, big, { "paystack-signature": sign(big) });
      expect(res.statusCode).toBe(413);
      expect(t.store.events()).toHaveLength(0);
    });

    it("answers 413 when the size is only discovered while streaming (no Content-Length)", async () => {
      const t = start({ bodyLimitBytes: limit });
      const chunks = Readable.from([Buffer.from(big.slice(0, 1500)), Buffer.from(big.slice(1500))]);
      const res = await deliver(t, chunks, { "paystack-signature": sign(big) });
      expect(res.statusCode).toBe(413);
    });

    it("accepts a body exactly at the limit and refuses one byte more", async () => {
      const t = start({ bodyLimitBytes: limit });
      const exact = JSON.stringify({ filler: "x".repeat(limit - 13) });
      expect(Buffer.byteLength(exact)).toBe(limit);
      const atLimit = await deliver(t, exact, { "paystack-signature": sign(exact) });
      expect(atLimit.statusCode).toBe(200);

      const over = JSON.stringify({ filler: "x".repeat(limit - 12) });
      expect(Buffer.byteLength(over)).toBe(limit + 1);
      const tooBig = await deliver(t, over, { "paystack-signature": sign(over) });
      expect(tooBig.statusCode).toBe(413);
    });
  });

  describe("other refusals", () => {
    it("answers 401 for a missing signature and for an empty body", async () => {
      const t = start();
      expect((await deliver(t, RAW_BODY, {})).statusCode).toBe(401);
      const empty = await t.app.inject({ method: "POST", url: URL });
      expect(empty.statusCode).toBe(401);
      expect(empty.json()).toEqual(REJECTED);
    });

    it("answers 415 for a content type other than application/json", async () => {
      const t = start();
      const res = await t.app.inject({
        method: "POST",
        url: URL,
        headers: { "content-type": "text/plain", "paystack-signature": sign(RAW_BODY) },
        payload: RAW_BODY,
      });
      expect(res.statusCode).toBe(415);
    });

    it("matches application/json with a charset or another case, and refuses lookalikes", async () => {
      const t = start();
      const headers = { "paystack-signature": sign(RAW_BODY) };
      const send = (contentType: string) =>
        t.app.inject({
          method: "POST",
          url: URL,
          headers: { ...headers, "content-type": contentType },
          payload: RAW_BODY,
        });
      expect((await send("application/json; charset=utf-8")).statusCode).toBe(200);
      expect((await send("Application/JSON")).statusCode).toBe(200);
      expect((await send("application/vnd.api+json")).statusCode).toBe(415);
      expect((await send("application/jsonx")).statusCode).toBe(415);
    });

    it("gives every failure the same 401 body, so a caller cannot tell the checks apart", async () => {
      const t = start();
      const bodies = await Promise.all([
        deliver(t, RAW_BODY, {}),
        deliver(t, RAW_BODY, { "paystack-signature": "garbage" }),
        deliver(t, RAW_BODY, { "paystack-signature": sign(RAW_BODY, NOW_SECONDS - 1000) }),
        deliver(t, RAW_BODY, { "paystack-signature": sign("other") }),
      ]);
      for (const res of bodies) {
        expect(res.statusCode).toBe(401);
        expect(res.json()).toEqual(REJECTED);
      }
    });

    it("logs the reason, and never the body, a signature or a secret", async () => {
      const lines: string[] = [];
      const logStream = new Writable({
        write(chunk: Buffer, _encoding, done) {
          lines.push(chunk.toString());
          done();
        },
      });
      const t = start({ logStream });
      const header = sign("tampered");
      await deliver(t, RAW_BODY, { "paystack-signature": header });

      const log = lines.join("");
      expect(log).toContain('"reason":"no_match"');
      expect(log).not.toContain("ref_fake_0001"); // the body
      expect(log).not.toContain(header.split(":")[1] ?? "?"); // the signature
      expect(log).not.toContain(SECRET_CURRENT);
    });
  });

  describe("the deprecated X-Paystack-Signature", () => {
    it("is accepted only when Paystack-Signature is absent and a secret key is configured", async () => {
      const legacy = hmacHex(LEGACY_SECRET_KEY, RAW_BODY);
      const t = start();
      expect((await deliver(t, RAW_BODY, { "x-paystack-signature": legacy })).statusCode).toBe(200);

      const off = start({ legacySecretKey: undefined });
      expect((await deliver(off, RAW_BODY, { "x-paystack-signature": legacy })).statusCode).toBe(
        401,
      );
    });
  });

  describe("startup", () => {
    it("refuses to start with no secrets, or with a blank one", async () => {
      await expect(start({ secrets: [], legacySecretKey: undefined }).app.ready()).rejects.toThrow(
        /at least one/,
      );
      await expect(start({ secrets: ["  "] }).app.ready()).rejects.toThrow(/empty secret/);
    });
  });
});

describe("scenario 2: duplicate and replay", () => {
  it("answers 200 for the same signed body twice and stores one event", async () => {
    const t = start();
    const headers = { "paystack-signature": sign(RAW_BODY) };
    const first = await deliver(t, RAW_BODY, headers);
    const second = await deliver(t, RAW_BODY, headers);
    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    expect(second.json()).toEqual({});
    expect(t.store.events()).toHaveLength(1);
  });

  it("absorbs a resend that carries a new timestamp and so a different signature", async () => {
    const t = start();
    const original = sign(RAW_BODY, NOW_SECONDS - 120);
    const resend = sign(RAW_BODY, NOW_SECONDS);
    expect(resend).not.toBe(original); // the signature can never be the dedupe key
    await deliver(t, RAW_BODY, { "paystack-signature": original });
    const res = await deliver(t, RAW_BODY, { "paystack-signature": resend });
    expect(res.statusCode).toBe(200);
    expect(t.store.events()).toHaveLength(1);
  });

  it("creates exactly one event when two identical deliveries arrive at the same moment", async () => {
    const t = start();
    const headers = { "paystack-signature": sign(RAW_BODY) };
    const results = await Promise.all([
      deliver(t, RAW_BODY, headers),
      deliver(t, RAW_BODY, headers),
    ]);
    expect(results.map((res) => res.statusCode)).toEqual([200, 200]);
    expect(t.store.events()).toHaveLength(1);
  });

  it("does not over-dedupe: a different event is stored as a second row", async () => {
    const t = start();
    const other = RAW_BODY.replace("302961", "302962");
    await deliver(t, RAW_BODY, { "paystack-signature": sign(RAW_BODY) });
    await deliver(t, other, { "paystack-signature": sign(other) });
    expect(t.store.events()).toHaveLength(2);
  });

  it("checks the signature before the store, so an unsigned copy of a stored event is refused", async () => {
    const t = start();
    await deliver(t, RAW_BODY, { "paystack-signature": sign(RAW_BODY) });
    const forged = await deliver(t, RAW_BODY, {});
    expect(forged.statusCode).toBe(401);
    expect(t.store.events()).toHaveLength(1);
  });

  it("uses an injected dedupe key when one is given", async () => {
    const store = createInMemoryEventStore();
    expect(
      await store.insertIfNew({
        dedupeKey: "a",
        rawBody: Buffer.from("1"),
        receivedAt: new Date(0),
      }),
    ).toBe("inserted");
    expect(
      await store.insertIfNew({
        dedupeKey: "a",
        rawBody: Buffer.from("2"),
        receivedAt: new Date(0),
      }),
    ).toBe("duplicate");
  });
});
