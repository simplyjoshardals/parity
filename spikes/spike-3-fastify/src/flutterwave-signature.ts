import { createHash, createHmac, timingSafeEqual } from "node:crypto";

// Spike 3F (T0b.6, scenario 10): verification of Flutterwave's webhook signatures. Like the Paystack
// verifier (paystack-signature.ts) it is a pure function: raw bytes and header values in, a typed result
// out, no clock and no environment. The schemes are the ones in ARCHITECTURE.md section 6, read from
// Flutterwave's documentation on 30 Nov 2026 and NOT yet checked against a real capture:
//   v4: header `flutterwave-signature`, the Base64 HMAC-SHA256 of the raw body, keyed with the secret hash.
//   v3: header `verif-hash`, the secret hash itself, sent as a static string. It signs nothing.
// The documentation conflicts with itself on v4 (the same page has snippets that compare the header to
// the secret hash directly). `probeFlutterwaveSignature` below is how the real capture settles it.

export const FLUTTERWAVE_V4_HEADER = "flutterwave-signature";
export const FLUTTERWAVE_V3_HEADER = "verif-hash";

// HMAC-SHA256 is 32 bytes: 44 Base64 characters, the last one `=`.
const BASE64_SHA256 = /^[A-Za-z0-9+/]{43}=$/;

export type HeaderValue = string | readonly string[] | undefined;

export type FlutterwaveVerifyInput = {
  /** The bytes exactly as they arrived. Never a re-serialised object. */
  readonly rawBody: Buffer;
  /** `flutterwave-signature` (v4). */
  readonly v4Header: HeaderValue;
  /** `verif-hash` (v3). */
  readonly v3Header: HeaderValue;
  /** The secret hash(es) set on the Flutterwave dashboard. More than one only while one is replaced. */
  readonly secretHashes: readonly string[];
};

export type FlutterwaveFailureReason = "missing_header" | "malformed_header" | "no_match";

export type FlutterwaveVerifyResult =
  | { readonly ok: true; readonly scheme: "v4_hmac" | "v3_static"; readonly secretIndex: number }
  | { readonly ok: false; readonly reason: FlutterwaveFailureReason };

const fail = (reason: FlutterwaveFailureReason): FlutterwaveVerifyResult => ({
  ok: false,
  reason,
});

const sha256 = (text: string): Buffer => createHash("sha256").update(text, "utf8").digest();

/**
 * Equal strings, in constant time and without revealing the length: both sides are hashed first, so
 * `timingSafeEqual` always gets two buffers of 32 bytes.
 */
function sameText(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

/**
 * Verifies a Flutterwave delivery. The v4 header is used when it is present, and only then: an invalid
 * `flutterwave-signature` never falls through to `verif-hash` (the same rule as the Paystack headers),
 * because a caller could otherwise pick the weaker scheme. A blank secret never matches anything, so an
 * empty `verif-hash` cannot be accepted by an unset secret.
 */
export function verifyFlutterwaveSignature(input: FlutterwaveVerifyInput): FlutterwaveVerifyResult {
  const secrets = input.secretHashes.map((secret) => (secret.trim() === "" ? null : secret));
  if (input.v4Header !== undefined) return verifyV4(input.rawBody, input.v4Header, secrets);
  if (input.v3Header !== undefined) return verifyV3(input.v3Header, secrets);
  return fail("missing_header");
}

function verifyV4(
  rawBody: Buffer,
  header: HeaderValue,
  secrets: readonly (string | null)[],
): FlutterwaveVerifyResult {
  if (typeof header !== "string") return fail("malformed_header");
  const text = header.trim();
  if (!BASE64_SHA256.test(text)) return fail("malformed_header");
  const received = Buffer.from(text, "base64");

  let matched = -1;
  for (const [index, secret] of secrets.entries()) {
    if (secret === null) continue;
    const expected = createHmac("sha256", secret).update(rawBody).digest();
    // Every secret is compared, with no early exit.
    if (timingSafeEqual(expected, received) && matched === -1) matched = index;
  }
  return matched === -1 ? fail("no_match") : { ok: true, scheme: "v4_hmac", secretIndex: matched };
}

function verifyV3(
  header: HeaderValue,
  secrets: readonly (string | null)[],
): FlutterwaveVerifyResult {
  if (typeof header !== "string") return fail("malformed_header");
  const text = header.trim();
  if (text === "") return fail("malformed_header");

  let matched = -1;
  for (const [index, secret] of secrets.entries()) {
    if (secret === null) continue;
    if (sameText(text, secret) && matched === -1) matched = index;
  }
  return matched === -1
    ? fail("no_match")
    : { ok: true, scheme: "v3_static", secretIndex: matched };
}

/**
 * What a real delivery's header is made of, for the 3F measurement. Reports which constructions match
 * and never decides anything: do NOT use this to accept a request. The three are the two readings of the
 * v4 page (an HMAC of the body, or the secret hash itself) and the HMAC written in hex instead of Base64,
 * which is what several other providers send.
 */
export type FlutterwaveProbe = {
  /** The documented scheme: Base64 of HMAC-SHA256(body, secretHash). */
  readonly hmacSha256Base64: boolean;
  /** The same HMAC written in hex. */
  readonly hmacSha256Hex: boolean;
  /** The header IS the secret hash, as in v3 and in the contradicting snippets on the v4 page. */
  readonly staticEqualsSecret: boolean;
};

export function probeFlutterwaveSignature(
  rawBody: Buffer,
  header: string,
  secretHash: string,
): FlutterwaveProbe {
  const text = header.trim();
  const mac = createHmac("sha256", secretHash).update(rawBody).digest();
  return {
    hmacSha256Base64: sameText(text, mac.toString("base64")),
    hmacSha256Hex: sameText(text.toLowerCase(), mac.toString("hex")),
    staticEqualsSecret: sameText(text, secretHash),
  };
}
