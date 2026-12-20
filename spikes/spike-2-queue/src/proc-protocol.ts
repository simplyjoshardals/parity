// Spike 2C (T0b.11), scenario 9: what the test and the two child processes (src/api-process.ts,
// src/worker-process.ts) say to each other. Pure and unit-tested, like src/worker-protocol.ts.
//
// Test -> child:   one line, `stop`, on stdin: shut down cleanly. (A signal would not do: SIGTERM
//                  is not delivered as a catchable signal on Windows, and the dev machines include
//                  Windows. SIGKILL, for the crash case, is sent by the OS and needs no protocol.)
// Child -> test:   one JSON object per line on stdout.
import { parseSpikeDatabaseUrl, type SpikeDatabaseUrlError } from "./env.js";

export const PROC_DATABASE_VARIABLE = "SPIKE_2_PROC_DATABASE_URL";
export const PROC_QUEUE_VARIABLE = "SPIKE_2_PROC_QUEUE";
export const PROC_POOLS_VARIABLE = "SPIKE_2_PROC_POOLS";
export const STOP_COMMAND = "stop";

export type ProcEvent =
  | { readonly event: "listening"; readonly port: number }
  | { readonly event: "ready" }
  | { readonly event: "stopped" }
  | { readonly event: "error"; readonly message: string };

export function formatProcEvent(event: ProcEvent): string {
  return JSON.stringify(event);
}

/** Returns null for any line that is not a known event (a library's stray output, say). */
export function parseProcEvent(line: string): ProcEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  switch (record["event"]) {
    case "listening": {
      const port = record["port"];
      return typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65536
        ? { event: "listening", port }
        : null;
    }
    case "ready":
      return { event: "ready" };
    case "stopped":
      return { event: "stopped" };
    case "error":
      return typeof record["message"] === "string"
        ? { event: "error", message: record["message"] }
        : null;
    default:
      return null;
  }
}

export interface ProcConfig {
  readonly databaseUrl: string;
  readonly queue: string;
  /** Prisma's pool and pg-boss's pool, each sized on purpose (ARCHITECTURE.md 3.6). */
  readonly prismaPool: number;
  readonly bossPool: number;
}

export type ProcConfigError =
  | { readonly kind: "database_url"; readonly error: SpikeDatabaseUrlError }
  | { readonly kind: "invalid_queue" }
  | { readonly kind: "invalid_pools" };

export type ProcConfigResult =
  | { readonly ok: true; readonly value: ProcConfig }
  | { readonly ok: false; readonly error: ProcConfigError };

const QUEUE = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const DEFAULT_POOLS = { prisma: 5, boss: 2 } as const;
const MAX_POOL = 50;

function parsePools(raw: string | undefined): { prisma: number; boss: number } | null {
  if (raw === undefined || raw.trim() === "") return { ...DEFAULT_POOLS };
  const match = /^(\d{1,2}),(\d{1,2})$/.exec(raw.trim());
  if (match === null) return null;
  const prisma = Number(match[1]);
  const boss = Number(match[2]);
  const valid = (n: number): boolean => n >= 1 && n <= MAX_POOL;
  return valid(prisma) && valid(boss) ? { prisma, boss } : null;
}

export function parseProcEnv(env: Readonly<Record<string, string | undefined>>): ProcConfigResult {
  const database = parseSpikeDatabaseUrl(env[PROC_DATABASE_VARIABLE]);
  if (!database.ok) return { ok: false, error: { kind: "database_url", error: database.error } };
  const queue = env[PROC_QUEUE_VARIABLE];
  if (queue === undefined || !QUEUE.test(queue))
    return { ok: false, error: { kind: "invalid_queue" } };
  const pools = parsePools(env[PROC_POOLS_VARIABLE]);
  if (pools === null) return { ok: false, error: { kind: "invalid_pools" } };
  return {
    ok: true,
    value: { databaseUrl: database.url, queue, prismaPool: pools.prisma, bossPool: pools.boss },
  };
}

export function describeProcConfigError(error: ProcConfigError): string {
  switch (error.kind) {
    case "database_url":
      return `${PROC_DATABASE_VARIABLE} is not usable (${error.error.kind}).`;
    case "invalid_queue":
      return `${PROC_QUEUE_VARIABLE} must be a lower-case queue name.`;
    case "invalid_pools":
      return `${PROC_POOLS_VARIABLE} must look like "5,2" (Prisma pool, pg-boss pool; 1 to ${MAX_POOL}).`;
  }
}
