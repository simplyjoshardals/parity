// Spike 3F (T0b.6): the Flutterwave verifier, against values this file computes itself from the
// documented algorithm. Nothing here is a real Flutterwave capture: that is real-fixtures.test.ts, which
// runs the same verifier over bytes Flutterwave signed.
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  FLUTTERWAVE_V3_HEADER,
  FLUTTERWAVE_V4_HEADER,
  probeFlutterwaveSignature,
  verifyFlutterwaveSignature,
} from "../src/flutterwave-signature.js";

const SECRET = "FAKE-secret-hash-0000000000000001";
const OLD_SECRET = "FAKE-secret-hash-0000000000000000";

// The traps a re-serialising parser changes: spacing, a line break, `1.50`, an escaped character.
const RAW_BODY = Buffer.from(
  `{ "id": "wbk_FAKE0001", "timestamp": 1797336000000, "type": "charge.completed",
  "data": { "amount": 50.00, "fee": 1.50, "customer": { "name": "Ad\\u00e9" } } }`,
  "utf8",
);

const v4 = (body: Buffer, secret: string): string =>
  createHmac("sha256", secret).update(body).digest("base64");

const verify = (overrides: Partial<Parameters<typeof verifyFlutterwaveSignature>[0]> = {}) =>
  verifyFlutterwaveSignature({
    rawBody: RAW_BODY,
    v4Header: v4(RAW_BODY, SECRET),
    v3Header: undefined,
    secretHashes: [SECRET],
    ...overrides,
  });

describe("v4: Base64 HMAC-SHA256 of the raw body", () => {
  it("accepts a correctly signed body", () => {
    expect(verify()).toEqual({ ok: true, scheme: "v4_hmac", secretIndex: 0 });
  });

  it("refuses one changed byte", () => {
    const changed = Buffer.from(RAW_BODY);
    changed[changed.length - 3] = (changed[changed.length - 3] ?? 0) ^ 1;
    expect(verify({ rawBody: changed })).toEqual({ ok: false, reason: "no_match" });
  });

  it("refuses a body that was parsed and written out again", () => {
    const reserialised = Buffer.from(JSON.stringify(JSON.parse(RAW_BODY.toString("utf8"))));
    expect(reserialised.equals(RAW_BODY)).toBe(false);
    expect(verify({ rawBody: reserialised })).toEqual({ ok: false, reason: "no_match" });
  });

  it("refuses the wrong secret", () => {
    expect(verify({ secretHashes: [OLD_SECRET] })).toEqual({ ok: false, reason: "no_match" });
  });

  it("finds the matching secret in a list and says which one", () => {
    expect(verify({ secretHashes: [OLD_SECRET, SECRET] })).toEqual({
      ok: true,
      scheme: "v4_hmac",
      secretIndex: 1,
    });
  });

  it.each([
    ["not base64", "!!!not-base64!!!"],
    ["empty", ""],
    ["too short", "AAAA"],
    ["hex instead of base64", createHmac("sha256", SECRET).update(RAW_BODY).digest("hex")],
    ["no padding", v4(RAW_BODY, SECRET).replace(/=$/, "")],
  ])("calls a header that is %s malformed, not a mismatch", (_label, header) => {
    expect(verify({ v4Header: header })).toEqual({ ok: false, reason: "malformed_header" });
  });

  it("refuses a header sent twice and not joined", () => {
    const header = v4(RAW_BODY, SECRET);
    expect(verify({ v4Header: [header, header] })).toEqual({
      ok: false,
      reason: "malformed_header",
    });
  });

  it("ignores blank secrets, so an unset one never matches", () => {
    expect(verify({ secretHashes: ["", "   "] })).toEqual({ ok: false, reason: "no_match" });
  });

  it("never accepts the static secret in the v4 header", () => {
    expect(verify({ v4Header: SECRET })).toEqual({ ok: false, reason: "malformed_header" });
  });
});

describe("v3: the static secret hash", () => {
  const v3Only = (v3Header: string | readonly string[] | undefined, secretHashes = [SECRET]) =>
    verify({ v4Header: undefined, v3Header, secretHashes });

  it("accepts the right hash and says it signs nothing by accepting any body", () => {
    expect(v3Only(SECRET)).toEqual({ ok: true, scheme: "v3_static", secretIndex: 0 });
    expect(
      verifyFlutterwaveSignature({
        rawBody: Buffer.from("{}"),
        v4Header: undefined,
        v3Header: SECRET,
        secretHashes: [SECRET],
      }),
    ).toMatchObject({ ok: true });
  });

  it("refuses a different hash, including one of another length", () => {
    expect(v3Only("nope")).toEqual({ ok: false, reason: "no_match" });
    expect(v3Only(`${SECRET}x`)).toEqual({ ok: false, reason: "no_match" });
    expect(v3Only(SECRET.slice(0, -1))).toEqual({ ok: false, reason: "no_match" });
  });

  it("refuses an empty header, and an empty secret does not match it", () => {
    expect(v3Only("")).toEqual({ ok: false, reason: "malformed_header" });
    expect(v3Only("   ", [""])).toEqual({ ok: false, reason: "malformed_header" });
    expect(v3Only("x", [""])).toEqual({ ok: false, reason: "no_match" });
  });

  it("refuses a header sent twice", () => {
    expect(v3Only([SECRET, SECRET])).toEqual({ ok: false, reason: "malformed_header" });
  });
});

describe("which header is used", () => {
  it("refuses a delivery with neither", () => {
    expect(verify({ v4Header: undefined, v3Header: undefined })).toEqual({
      ok: false,
      reason: "missing_header",
    });
  });

  it("does not fall through to verif-hash when the v4 header is invalid", () => {
    expect(verify({ v4Header: v4(RAW_BODY, OLD_SECRET), v3Header: SECRET })).toEqual({
      ok: false,
      reason: "no_match",
    });
  });

  it("names the headers in lower case, the way Fastify gives them", () => {
    expect(FLUTTERWAVE_V4_HEADER).toBe("flutterwave-signature");
    expect(FLUTTERWAVE_V3_HEADER).toBe("verif-hash");
  });
});

describe("probeFlutterwaveSignature (a measurement, never a decision)", () => {
  it("tells the documented HMAC from the contradicting readings", () => {
    const base64 = v4(RAW_BODY, SECRET);
    const hex = createHmac("sha256", SECRET).update(RAW_BODY).digest("hex");
    expect(probeFlutterwaveSignature(RAW_BODY, base64, SECRET)).toEqual({
      hmacSha256Base64: true,
      hmacSha256Hex: false,
      staticEqualsSecret: false,
    });
    expect(probeFlutterwaveSignature(RAW_BODY, hex, SECRET)).toEqual({
      hmacSha256Base64: false,
      hmacSha256Hex: true,
      staticEqualsSecret: false,
    });
    expect(probeFlutterwaveSignature(RAW_BODY, SECRET, SECRET)).toEqual({
      hmacSha256Base64: false,
      hmacSha256Hex: false,
      staticEqualsSecret: true,
    });
  });

  it("reports nothing for a header that matches no reading", () => {
    expect(probeFlutterwaveSignature(RAW_BODY, "something else", SECRET)).toEqual({
      hmacSha256Base64: false,
      hmacSha256Hex: false,
      staticEqualsSecret: false,
    });
  });
});
