import { createHmac, timingSafeEqual } from "node:crypto";

// Spike 3A (T0b.1): verification of Paystack's webhook signatures. A pure function: raw bytes and
// header values in, a typed result out. It reads no clock and no environment, so a test controls
// both. The scheme is the one in ARCHITECTURE.md section 6 (verified against Paystack's v2 docs on
// 2 Dec 2026). It has NOT been checked against a real capture yet: that is T0b.6.

/** Paystack's documented tolerance between the signed `t` and the server clock, in seconds. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

/** Fastify lower-cases header names, so these are the keys to read from `request.headers`. */
export const SIGNATURE_HEADER = "paystack-signature";
export const LEGACY_SIGNATURE_HEADER = "x-paystack-signature";

// HMAC-SHA512 is 64 bytes, which is 128 hex characters.
const SIGNATURE_HEX = /^[0-9a-fA-F]{128}$/;
// Digits only, at most 15 of them: always a safe integer, and no sign, no exponent, no spaces.
const TIMESTAMP = /^\d{1,15}$/;
// During a rotation there are two entries. Ten is far more than any real header, and bounds work.
const MAX_V1_ENTRIES = 10;

export type HeaderValue = string | readonly string[] | undefined;

export type VerifyInput = {
  /** The bytes exactly as they arrived. Never a re-serialised object. */
  readonly rawBody: Buffer;
  /** `Paystack-Signature`: `t=<unix>,v1=<kid>:<hex>[,v1=<kid>:<hex>]`. */
  readonly signatureHeader: HeaderValue;
  /** `X-Paystack-Signature` (deprecated): the hex HMAC-SHA512 of the raw body. */
  readonly legacySignatureHeader: HeaderValue;
  /** Webhook signing secrets, whole (`whsec_` prefix included). More than one during a rotation. */
  readonly signingSecrets: readonly string[];
  /** The secret key for the deprecated header. `undefined` switches the fallback off. */
  readonly legacySecretKey: string | undefined;
  /** Server time in whole seconds since the epoch. */
  readonly nowSeconds: number;
};

/**
 * Why a delivery was refused. For the log and for tests, never for the caller: every failure is
 * the same 401, so a caller learns nothing about which check it failed.
 * - missing_header: neither header this server accepts was sent
 * - malformed_header: a header was sent but is not in the documented shape
 * - timestamp_out_of_tolerance: `t` is more than 300 seconds from the server clock
 * - no_match: well formed, but no signature matches any configured secret
 */
export type VerifyFailureReason =
  "missing_header" | "malformed_header" | "timestamp_out_of_tolerance" | "no_match";

export type VerifyResult =
  | { readonly ok: true; readonly scheme: "v1"; readonly secretIndex: number }
  | { readonly ok: true; readonly scheme: "legacy" }
  | { readonly ok: false; readonly reason: VerifyFailureReason };

const fail = (reason: VerifyFailureReason): VerifyResult => ({ ok: false, reason });

type ParsedSignatureHeader = {
  readonly timestamp: number;
  readonly signatures: readonly Buffer[];
};

/**
 * Reads `t=<unix>,v1=<kid>:<hex>,...`. Fields it does not know are ignored, as the docs say.
 * The `kid` is not used: the configured secrets are a plain list, so every signature is tried
 * against every secret. A `v1` value without a `:` is read as bare hex, so a format detail we have
 * not seen on a real capture cannot reject a good delivery. That costs nothing: only the bytes
 * of the HMAC are compared.
 */
function parseSignatureHeader(header: string): ParsedSignatureHeader | null {
  const timestamps: string[] = [];
  const signatures: Buffer[] = [];
  let v1Count = 0;

  for (const part of header.split(",")) {
    const equals = part.indexOf("=");
    if (equals === -1) continue;
    const key = part.slice(0, equals).trim();
    const value = part.slice(equals + 1).trim();

    if (key === "t") {
      timestamps.push(value);
    } else if (key === "v1") {
      v1Count += 1;
      const hex = value.slice(value.lastIndexOf(":") + 1);
      if (SIGNATURE_HEX.test(hex)) signatures.push(Buffer.from(hex, "hex"));
    }
  }

  const [timestamp] = timestamps;
  // Exactly one `t`: two of them (a header repeated and joined) is ambiguous, so refuse it.
  if (timestamps.length !== 1 || timestamp === undefined || !TIMESTAMP.test(timestamp)) return null;
  if (v1Count > MAX_V1_ENTRIES || signatures.length === 0) return null;
  return { timestamp: Number(timestamp), signatures };
}

function hmacSha512(secret: string, ...chunks: readonly (string | Buffer)[]): Buffer {
  const hmac = createHmac("sha512", secret);
  for (const chunk of chunks) hmac.update(chunk);
  return hmac.digest();
}

/** Verifies the current scheme, and falls back to the deprecated header only when it is absent. */
export function verifyPaystackSignature(input: VerifyInput): VerifyResult {
  if (input.signatureHeader !== undefined) return verifyCurrent(input, input.signatureHeader);
  return verifyLegacy(input);
}

function verifyCurrent(input: VerifyInput, header: HeaderValue): VerifyResult {
  // An array means the header was sent more than once and not joined. Ambiguous: refuse it.
  if (typeof header !== "string") return fail("malformed_header");
  const parsed = parseSignatureHeader(header);
  if (!parsed) return fail("malformed_header");

  if (Math.abs(input.nowSeconds - parsed.timestamp) > SIGNATURE_TOLERANCE_SECONDS) {
    return fail("timestamp_out_of_tolerance");
  }

  // The signed text is `t`, a dot, then the raw body. `t` comes from the header, so changing it
  // changes the expected MAC: a captured delivery cannot be given a fresh timestamp.
  const prefix = `${parsed.timestamp}.`;
  let matchedIndex = -1;
  for (const [index, secret] of input.signingSecrets.entries()) {
    const expected = hmacSha512(secret, prefix, input.rawBody);
    for (const candidate of parsed.signatures) {
      // Every pair is compared, with no early exit, so timing does not reveal which one matched.
      const equal = timingSafeEqual(expected, candidate);
      if (equal && matchedIndex === -1) matchedIndex = index;
    }
  }

  return matchedIndex === -1
    ? fail("no_match")
    : { ok: true, scheme: "v1", secretIndex: matchedIndex };
}

function verifyLegacy(input: VerifyInput): VerifyResult {
  const { legacySecretKey, legacySignatureHeader } = input;
  if (legacySecretKey === undefined || legacySignatureHeader === undefined) {
    return fail("missing_header");
  }
  if (typeof legacySignatureHeader !== "string") return fail("malformed_header");
  const hex = legacySignatureHeader.trim();
  if (!SIGNATURE_HEX.test(hex)) return fail("malformed_header");

  const matches = timingSafeEqual(
    hmacSha512(legacySecretKey, input.rawBody),
    Buffer.from(hex, "hex"),
  );
  return matches ? { ok: true, scheme: "legacy" } : fail("no_match");
}
