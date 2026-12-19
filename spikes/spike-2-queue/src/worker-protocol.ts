// Spike 2B (T0b.10): the small contract between a test and the child process it SIGKILLs
// (src/crash-worker.ts). Two directions, both validated where they come in:
//   - environment, test to child: the database URL and the queue name (parseCrashWorkerEnv)
//   - stdout, child to test: one JSON object per line (parseWorkerEvent)
// Pure functions, so they run in plain `pnpm test`.
import {
  SPIKE_DATABASE_VARIABLE,
  parseSpikeDatabaseUrl,
  type SpikeDatabaseUrlError,
} from "./env.js";

export const CRASH_QUEUE_VARIABLE = "SPIKE_2_CRASH_QUEUE";
export const CRASH_AT_VARIABLE = "SPIKE_2_CRASH_AT";

/**
 * Where in the job the child stops and waits to be killed:
 *   partial_write  after a committed write that is NOT the effect (the effect never happens)
 *   after_effect   after the effect is applied but before the job is completed (at-least-once)
 */
export const CRASH_POINTS = ["partial_write", "after_effect"] as const;
export type CrashPoint = (typeof CRASH_POINTS)[number];

export interface CrashWorkerConfig {
  readonly databaseUrl: string;
  readonly queue: string;
  readonly crashAt: CrashPoint;
}

export type CrashWorkerConfigError =
  | { readonly kind: "database_url"; readonly error: SpikeDatabaseUrlError }
  | { readonly kind: "missing_queue" }
  | { readonly kind: "invalid_queue"; readonly reason: string }
  | { readonly kind: "missing_crash_point" }
  | { readonly kind: "invalid_crash_point" };

export type CrashWorkerConfigResult =
  | { readonly ok: true; readonly value: CrashWorkerConfig }
  | { readonly ok: false; readonly error: CrashWorkerConfigError };

const QUEUE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

export function parseCrashWorkerEnv(
  env: Readonly<Record<string, string | undefined>>,
): CrashWorkerConfigResult {
  // Same rule as the tests: refuse any database that is not recon_spike2, before connecting.
  const database = parseSpikeDatabaseUrl(env[SPIKE_DATABASE_VARIABLE]);
  if (!database.ok) return { ok: false, error: { kind: "database_url", error: database.error } };

  const queue = env[CRASH_QUEUE_VARIABLE]?.trim();
  if (!queue) return { ok: false, error: { kind: "missing_queue" } };
  if (!QUEUE_NAME.test(queue)) {
    return {
      ok: false,
      error: {
        kind: "invalid_queue",
        reason: "use letters, digits, dot, dash or underscore, at most 63 characters",
      },
    };
  }

  const crashAt = env[CRASH_AT_VARIABLE]?.trim();
  if (!crashAt) return { ok: false, error: { kind: "missing_crash_point" } };
  const point = CRASH_POINTS.find((candidate) => candidate === crashAt);
  if (point === undefined) return { ok: false, error: { kind: "invalid_crash_point" } };
  return { ok: true, value: { databaseUrl: database.url, queue, crashAt: point } };
}

export function describeCrashWorkerConfigError(error: CrashWorkerConfigError): string {
  switch (error.kind) {
    case "database_url":
      return `${SPIKE_DATABASE_VARIABLE} is not usable (${error.error.kind}).`;
    case "missing_queue":
      return `${CRASH_QUEUE_VARIABLE} is not set.`;
    case "invalid_queue":
      return `${CRASH_QUEUE_VARIABLE} is invalid: ${error.reason}.`;
    case "missing_crash_point":
      return `${CRASH_AT_VARIABLE} is not set.`;
    case "invalid_crash_point":
      return `${CRASH_AT_VARIABLE} must be one of ${CRASH_POINTS.join(", ")}.`;
  }
}

export type WorkerEvent =
  /** The child registered its worker and is polling. */
  | { readonly event: "started" }
  /** The child committed a partial write for `ref` while holding job `jobId`, and now waits. */
  | { readonly event: "partial-written"; readonly ref: string; readonly jobId: string }
  /** The child committed the business effect for `ref` while holding job `jobId`, and now waits. */
  | { readonly event: "effect-written"; readonly ref: string; readonly jobId: string };

export function formatWorkerEvent(event: WorkerEvent): string {
  return JSON.stringify(event);
}

/** Returns null for any line that is not a known event (a log line, a stack trace, noise). */
export function parseWorkerEvent(line: string): WorkerEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record["event"] === "started") return { event: "started" };
  const ref = record["ref"];
  const jobId = record["jobId"];
  if (typeof ref !== "string" || typeof jobId !== "string") return null;
  if (record["event"] === "partial-written") return { event: "partial-written", ref, jobId };
  if (record["event"] === "effect-written") return { event: "effect-written", ref, jobId };
  return null;
}
