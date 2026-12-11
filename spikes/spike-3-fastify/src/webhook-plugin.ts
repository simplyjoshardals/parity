import { createHash } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { WebhookEventStore } from "./event-store.js";
import {
  LEGACY_SIGNATURE_HEADER,
  SIGNATURE_HEADER,
  verifyPaystackSignature,
} from "./paystack-signature.js";

// Spike 3A (scenarios 1 and 2): the webhook route with its own raw-body parser.
//
// IMPORTANT: this plugin is deliberately NOT wrapped in `fastify-plugin` (unlike errors.ts and
// helmet.ts in apps/api). Without `fp`, Fastify gives the plugin its own encapsulated context, so
// the Buffer parser below exists only for the routes registered here. With `fp` it would replace
// the JSON parser for the whole app. webhook.inject.test.ts proves both.

export const DEFAULT_BODY_LIMIT_BYTES = 256 * 1024;

export type PaystackWebhookOptions = {
  /** `PAYSTACK_WEBHOOK_SIGNING_SECRETS`, already split. More than one only during a rotation. */
  readonly signingSecrets: readonly string[];
  /** `PAYSTACK_SECRET_KEY`, for the deprecated header. Leave out to refuse that header. */
  readonly legacySecretKey?: string;
  readonly store: WebhookEventStore;
  /** Largest body accepted, in bytes. Checked before the signature, so keep it small. */
  readonly bodyLimitBytes?: number;
  /** Milliseconds since the epoch. Injected so tests control the 300-second window. */
  readonly now?: () => number;
  /**
   * PLACEHOLDER. A resend carries a new `t` and so a new signature, which is why the signature can
   * never be the key. Paystack documents no delivery id, so this hashes the raw bytes, which
   * works only if a resend has identical bytes. T0b.6 settles the real key from real captures.
   */
  readonly dedupeKey?: (rawBody: Buffer) => string;
};

const sha256Hex = (rawBody: Buffer): string => createHash("sha256").update(rawBody).digest("hex");

/** An empty or blank secret would let anyone who computes HMAC with "" through. Refuse to start. */
function assertUsableSecrets(options: PaystackWebhookOptions): void {
  const all = [...options.signingSecrets];
  if (options.legacySecretKey !== undefined) all.push(options.legacySecretKey);
  if (all.length === 0) {
    throw new Error("The Paystack webhook plugin needs at least one signing secret.");
  }
  if (all.some((secret) => secret.trim() === "")) {
    throw new Error("The Paystack webhook plugin was given an empty secret.");
  }
}

export const paystackWebhookPlugin: FastifyPluginAsync<PaystackWebhookOptions> = async (
  app,
  options,
) => {
  assertUsableSecrets(options);
  const bodyLimit = options.bodyLimitBytes ?? DEFAULT_BODY_LIMIT_BYTES;
  const now = options.now ?? Date.now;
  const dedupeKey = options.dedupeKey ?? sha256Hex;

  // Only this context: drop the inherited parsers, then accept JSON as raw bytes and nothing else.
  // Any other content type gets Fastify's 415 before the handler runs.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser<Buffer>(
    "application/json",
    { parseAs: "buffer", bodyLimit },
    (_request, body, done) => {
      done(null, body);
    },
  );

  app.post("/api/webhooks/paystack", { bodyLimit }, async (request, reply) => {
    // No content type and no body means no parser ran. Verify the empty body: it fails, as it must.
    const rawBody = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);

    const result = verifyPaystackSignature({
      rawBody,
      signatureHeader: request.headers[SIGNATURE_HEADER],
      legacySignatureHeader: request.headers[LEGACY_SIGNATURE_HEADER],
      signingSecrets: options.signingSecrets,
      legacySecretKey: options.legacySecretKey,
      nowSeconds: Math.floor(now() / 1000),
    });

    if (!result.ok) {
      // The reason is for the log only. Never the body, a signature or a secret.
      request.log.warn({ reason: result.reason }, "webhook signature rejected");
      return reply.code(401).send({ code: "WEBHOOK_SIGNATURE_INVALID" });
    }

    // Dedupe only after the signature is proven, so an unsigned caller can never touch the store.
    const outcome = await options.store.insertIfNew({
      dedupeKey: dedupeKey(rawBody),
      rawBody,
      receivedAt: new Date(now()),
    });
    request.log.info({ scheme: result.scheme, outcome }, "webhook accepted");
    // Accepted and duplicate answer the same, so Paystack stops retrying either way.
    return reply.code(200).send({});
  });
};
