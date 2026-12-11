import { createHmac } from "node:crypto";

// Hand-made values for the spike's tests. NOT a real Paystack capture (that is T0b.6), and the
// secrets are fake on purpose. The whole secret is the key, `whsec_` prefix included.

export const SECRET_CURRENT = "whsec_FAKE_current_0000000000000000";
export const SECRET_OLD = "whsec_FAKE_old_00000000000000000000";
export const LEGACY_SECRET_KEY = "sk_test_FAKE_0000000000000000000000";

/** Fixed server time for every test: 11 Dec 2026, 12:00:00 UTC. */
export const NOW_SECONDS = Date.UTC(2026, 11, 11, 12, 0, 0) / 1000;
export const NOW_MS = NOW_SECONDS * 1000;

/**
 * Shaped like a `charge.success` delivery, with the traps the Paystack docs name: spaces and a
 * line break, a number written `1.50`, an escaped character, and keys in a chosen order.
 * Parsing and re-serialising it changes the bytes, so the signature no longer matches.
 */
export const RAW_BODY = `{ "event": "charge.success",
  "data": { "id": 302961, "reference": "ref_fake_0001", "amount": 50000,
    "fees": 1.50, "customer": { "first_name": "Ad\\u00e9" } } }`;

export function hmacHex(secret: string, text: string | Buffer, prefix = ""): string {
  return createHmac("sha512", secret).update(prefix).update(text).digest("hex");
}

/** A `Paystack-Signature` value for one secret, built the way the docs describe. */
export function signedHeader(input: {
  readonly secret: string;
  readonly body: string | Buffer;
  readonly t: number;
  readonly kid?: string;
}): string {
  const signature = hmacHex(input.secret, input.body, `${input.t}.`);
  return `t=${input.t},v1=${input.kid ?? "k1"}:${signature}`;
}
