import Fastify, { LogController } from "fastify";
import { correlationIdHook, genReqId } from "./hooks/correlation-id.js";
import { errorsPlugin } from "./plugins/errors.js";
import { helmetPlugin } from "./plugins/helmet.js";
import { healthRoutes, type ReadinessCheck } from "./routes/health/index.js";

export type BuildAppOptions = {
  /** `false` silences logging (tests). A stream lets a test capture the JSON lines. */
  readonly logger?: { readonly level: string; readonly stream?: NodeJS.WritableStream } | false;
  /** What /readyz checks. Empty means ready as soon as the process is up. */
  readonly readiness?: readonly ReadinessCheck[];
  readonly readinessTimeoutMs?: number;
};

const PROBE_PATHS = new Set(["/healthz", "/readyz"]);

/**
 * Never log a secret, even if someone later adds a serializer that includes headers. Fastify's
 * default request serializer leaves headers out, so today this is a second lock on an open door.
 */
export const LOG_REDACTION = {
  paths: ["req.headers.authorization", "req.headers.cookie", 'res.headers["set-cookie"]'],
  censor: "[redacted]",
};

/**
 * Builds the API without listening, so tests use `app.inject()` and server.ts calls `listen()`.
 * Registration order matters: the correlation id and Helmet hooks and the error handlers must
 * exist before the routes that rely on them.
 */
export function buildApp(options: BuildAppOptions = {}) {
  const logger = options.logger ?? { level: "info" };

  const app = Fastify({
    logger:
      logger === false
        ? false
        : {
            level: logger.level,
            redact: LOG_REDACTION,
            ...(logger.stream && { stream: logger.stream }),
          },
    // The id comes from genReqId (validated), not from Fastify's own header handling.
    requestIdHeader: false,
    genReqId,
    logController: new LogController({
      // Every log line of a request carries the id under the same name the error body uses.
      requestIdLogLabel: "correlationId",
      // A probe every few seconds would drown the log. A failing /readyz logs its own warning.
      disableRequestLogging: (request) => PROBE_PATHS.has(request.url.split("?")[0] ?? ""),
    }),
  });

  void app.register(correlationIdHook);
  void app.register(helmetPlugin);
  void app.register(errorsPlugin);
  void app.register(healthRoutes, {
    readiness: options.readiness ?? [],
    timeoutMs: options.readinessTimeoutMs ?? 2_000,
  });

  return app;
}

export type App = ReturnType<typeof buildApp>;
