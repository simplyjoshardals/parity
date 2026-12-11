import { describe, expect, it } from "vitest";
import { SIGNATURE_TOLERANCE_SECONDS, verifyPaystackSignature } from "../src/paystack-signature.js";
import type { VerifyInput, VerifyResult } from "../src/paystack-signature.js";
import {
  hmacHex,
  LEGACY_SECRET_KEY,
  NOW_SECONDS,
  RAW_BODY,
  SECRET_CURRENT,
  SECRET_OLD,
  signedHeader,
} from "./fixtures.js";

const body = Buffer.from(RAW_BODY);

function verify(overrides: Partial<VerifyInput>): VerifyResult {
  return verifyPaystackSignature({
    rawBody: body,
    signatureHeader: undefined,
    legacySignatureHeader: undefined,
    signingSecrets: [SECRET_CURRENT],
    legacySecretKey: undefined,
    nowSeconds: NOW_SECONDS,
    ...overrides,
  });
}

const goodHeader = signedHeader({ secret: SECRET_CURRENT, body, t: NOW_SECONDS });
const goodSignature = hmacHex(SECRET_CURRENT, body, `${NOW_SECONDS}.`);

describe("Paystack-Signature (t. plus raw body, HMAC-SHA512)", () => {
  it("accepts a valid signature and says which secret matched", () => {
    expect(verify({ signatureHeader: goodHeader })).toEqual({
      ok: true,
      scheme: "v1",
      secretIndex: 0,
    });
  });

  it("fails when one byte of the body changes", () => {
    const changed = Buffer.from(body);
    changed[10] = (changed[10] ?? 0) ^ 1;
    expect(verify({ signatureHeader: goodHeader, rawBody: changed })).toEqual({
      ok: false,
      reason: "no_match",
    });
  });

  it("fails when the secret is not the whole one (the whsec_ prefix is part of the key)", () => {
    const withoutPrefix = signedHeader({
      secret: SECRET_CURRENT.replace("whsec_", ""),
      body,
      t: NOW_SECONDS,
    });
    expect(verify({ signatureHeader: withoutPrefix })).toEqual({ ok: false, reason: "no_match" });
  });

  it("fails when `t` is edited after signing, because `t` is part of the signed text", () => {
    const edited = goodHeader.replace(`t=${NOW_SECONDS}`, `t=${NOW_SECONDS + 1}`);
    expect(verify({ signatureHeader: edited })).toEqual({ ok: false, reason: "no_match" });
  });

  describe("the 300-second window, both directions", () => {
    const at = (offset: number): VerifyResult => {
      const t = NOW_SECONDS + offset;
      return verify({ signatureHeader: signedHeader({ secret: SECRET_CURRENT, body, t }) });
    };

    it("accepts exactly 300 seconds old or ahead", () => {
      expect(SIGNATURE_TOLERANCE_SECONDS).toBe(300);
      expect(at(-300).ok).toBe(true);
      expect(at(300).ok).toBe(true);
    });

    it("rejects 301 seconds old or ahead, even though the signature is valid", () => {
      expect(at(-301)).toEqual({ ok: false, reason: "timestamp_out_of_tolerance" });
      expect(at(301)).toEqual({ ok: false, reason: "timestamp_out_of_tolerance" });
    });
  });

  describe("rotation: several v1 entries and several secrets", () => {
    const stale = hmacHex(SECRET_OLD, body, `${NOW_SECONDS}.`);
    const wrong = "0".repeat(128);

    it("accepts when the first v1 entry matches and the second does not", () => {
      const header = `t=${NOW_SECONDS},v1=a:${goodSignature},v1=b:${wrong}`;
      expect(verify({ signatureHeader: header }).ok).toBe(true);
    });

    it("accepts when only the second v1 entry matches", () => {
      const header = `t=${NOW_SECONDS},v1=a:${wrong},v1=b:${goodSignature}`;
      expect(verify({ signatureHeader: header }).ok).toBe(true);
    });

    it("rejects when neither v1 entry matches", () => {
      const header = `t=${NOW_SECONDS},v1=a:${wrong},v1=b:${"1".repeat(128)}`;
      expect(verify({ signatureHeader: header })).toEqual({ ok: false, reason: "no_match" });
    });

    it("tries every configured secret and reports the index of the one that matched", () => {
      const header = `t=${NOW_SECONDS},v1=a:${stale},v1=b:${goodSignature}`;
      expect(
        verify({ signatureHeader: header, signingSecrets: [SECRET_OLD, SECRET_CURRENT] }),
      ).toEqual({
        ok: true,
        scheme: "v1",
        secretIndex: 0,
      });
      expect(
        verify({ signatureHeader: goodHeader, signingSecrets: [SECRET_OLD, SECRET_CURRENT] }),
      ).toEqual({ ok: true, scheme: "v1", secretIndex: 1 });
    });

    it("rejects a signature made with a secret that is no longer configured", () => {
      const header = `t=${NOW_SECONDS},v1=a:${stale}`;
      expect(verify({ signatureHeader: header })).toEqual({ ok: false, reason: "no_match" });
    });
  });

  describe("header shape", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["an empty header", ""],
      ["no t", `v1=a:${goodSignature}`],
      ["no v1", `t=${NOW_SECONDS}`],
      ["two t values", `t=${NOW_SECONDS},t=${NOW_SECONDS},v1=a:${goodSignature}`],
      ["a t with an exponent", `t=1e9,v1=a:${goodSignature}`],
      ["a negative t", `t=-5,v1=a:${goodSignature}`],
      ["a t with 16 digits", `t=1${"0".repeat(15)},v1=a:${goodSignature}`],
      ["a v1 that is not hex", `t=${NOW_SECONDS},v1=a:${"z".repeat(128)}`],
      ["a v1 of the wrong length", `t=${NOW_SECONDS},v1=a:${goodSignature.slice(2)}`],
      [
        "more than ten v1 entries",
        `t=${NOW_SECONDS},${Array.from({ length: 11 }, () => `v1=a:${goodSignature}`).join(",")}`,
      ],
    ];

    it.each(cases)("rejects %s as malformed", (_name, header) => {
      expect(verify({ signatureHeader: header })).toEqual({
        ok: false,
        reason: "malformed_header",
      });
    });

    it("rejects a header that arrived as an array", () => {
      expect(verify({ signatureHeader: [goodHeader, goodHeader] })).toEqual({
        ok: false,
        reason: "malformed_header",
      });
    });

    it("ignores fields it does not know, as the docs say", () => {
      const header = `v0=ignored,t=${NOW_SECONDS},extra=1,v1=a:${goodSignature},nonsense`;
      expect(verify({ signatureHeader: header }).ok).toBe(true);
    });

    it("reads a v1 value without a kid as bare hex, and upper-case hex as the same bytes", () => {
      expect(verify({ signatureHeader: `t=${NOW_SECONDS},v1=${goodSignature}` }).ok).toBe(true);
      const upper = goodSignature.toUpperCase();
      expect(verify({ signatureHeader: `t=${NOW_SECONDS},v1=a:${upper}` }).ok).toBe(true);
    });
  });
});

describe("X-Paystack-Signature (deprecated fallback)", () => {
  const legacy = hmacHex(LEGACY_SECRET_KEY, body);

  it("accepts the HMAC of the raw body when Paystack-Signature is absent", () => {
    expect(verify({ legacySignatureHeader: legacy, legacySecretKey: LEGACY_SECRET_KEY })).toEqual({
      ok: true,
      scheme: "legacy",
    });
  });

  it("fails when one byte of the body changes", () => {
    const changed = Buffer.from(body);
    changed[10] = (changed[10] ?? 0) ^ 1;
    expect(
      verify({
        rawBody: changed,
        legacySignatureHeader: legacy,
        legacySecretKey: LEGACY_SECRET_KEY,
      }),
    ).toEqual({ ok: false, reason: "no_match" });
  });

  it("is refused when no secret key is configured", () => {
    expect(verify({ legacySignatureHeader: legacy })).toEqual({
      ok: false,
      reason: "missing_header",
    });
  });

  it("is never a way round an invalid Paystack-Signature that is present", () => {
    const tampered = goodHeader.replace(`t=${NOW_SECONDS}`, `t=${NOW_SECONDS - 1}`);
    expect(
      verify({
        signatureHeader: tampered,
        legacySignatureHeader: legacy,
        legacySecretKey: LEGACY_SECRET_KEY,
      }),
    ).toEqual({ ok: false, reason: "no_match" });
  });

  it("reports missing_header when neither header is sent", () => {
    expect(verify({ legacySecretKey: LEGACY_SECRET_KEY })).toEqual({
      ok: false,
      reason: "missing_header",
    });
  });

  it("rejects a legacy value that is not 128 hex characters", () => {
    expect(verify({ legacySignatureHeader: "abc", legacySecretKey: LEGACY_SECRET_KEY })).toEqual({
      ok: false,
      reason: "malformed_header",
    });
  });
});
