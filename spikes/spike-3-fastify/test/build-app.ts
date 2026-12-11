import Fastify from "fastify";
import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import type { Writable } from "node:stream";
import { createInMemoryEventStore } from "../src/event-store.js";
import type { InMemoryEventStore } from "../src/event-store.js";
import { paystackWebhookPlugin } from "../src/webhook-plugin.js";
import type { PaystackWebhookOptions } from "../src/webhook-plugin.js";
import { LEGACY_SECRET_KEY, NOW_MS, SECRET_CURRENT } from "./fixtures.js";

export type TestApp = {
  readonly app: FastifyInstance;
  readonly store: InMemoryEventStore;
};

export type BuildTestAppOptions = {
  readonly secrets?: readonly string[];
  readonly legacySecretKey?: string | undefined;
  readonly bodyLimitBytes?: number;
  /** Registers `/echo` before or after the webhook plugin, to show order does not matter. */
  readonly echo?: "before" | "after";
  /** Replaces the plugin (the negative control wraps it in fastify-plugin). */
  readonly plugin?: FastifyPluginAsync<PaystackWebhookOptions>;
  readonly logStream?: Writable;
};

/**
 * A bare Fastify app with the webhook plugin and one ordinary JSON route. It is not `buildApp()`
 * from apps/api: spikes never import the app (ARCHITECTURE.md section 9), and the plugin has to
 * be proven on its own.
 */
export function buildTestApp(options: BuildTestAppOptions = {}): TestApp {
  const store = createInMemoryEventStore();
  const app = Fastify({
    logger: options.logStream ? { level: "info", stream: options.logStream } : false,
  });

  const registerEcho = (): void => {
    // Returns how the body arrived, so a test can tell a parsed object from raw bytes.
    app.post("/echo", async (request) => ({
      parsed: typeof request.body === "object" && !Buffer.isBuffer(request.body),
      body: Buffer.isBuffer(request.body) ? null : request.body,
    }));
  };

  if (options.echo === "before") registerEcho();
  void app.register(options.plugin ?? paystackWebhookPlugin, {
    signingSecrets: options.secrets ?? [SECRET_CURRENT],
    legacySecretKey: "legacySecretKey" in options ? options.legacySecretKey : LEGACY_SECRET_KEY,
    store,
    now: () => NOW_MS,
    ...(options.bodyLimitBytes !== undefined && { bodyLimitBytes: options.bodyLimitBytes }),
  });
  if (options.echo !== "before") registerEcho();

  return { app, store };
}
