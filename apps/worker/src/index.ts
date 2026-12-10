import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import {
  classifyDatabaseError,
  createPrismaClient,
  recordHeartbeat,
  removeHeartbeat,
} from "@parity/db";
import { pino } from "pino";
import { describeWorkerEnvError, parseWorkerEnv } from "./config.js";
import { createHeartbeatLoop, HEARTBEAT_INTERVAL_MS } from "./heartbeat.js";
import { makeWorkerId } from "./identity.js";

// The worker's process entry point (T0.15): connect, write worker_heartbeat every 10 seconds, and
// leave cleanly on SIGTERM or SIGINT. Job processing arrives with pg-boss in later tasks. Everything
// that decides behaviour lives in config.ts, heartbeat.ts and identity.ts, which tests reach
// without a process or a database.

// The acceptance criterion is "exits in under 5 seconds". This leaves a second of margin.
const SHUTDOWN_GRACE_MS = 4_000;

const parsed = parseWorkerEnv(process.env);
if (!parsed.ok) {
  // The logger does not exist yet, so this one goes straight to stderr.
  for (const error of parsed.errors) console.error(describeWorkerEnvError(error));
  process.exit(1);
}
const env = parsed.value;

// The same logger as the API's Fastify one: Pino, JSON lines, redaction of credential headers.
const log = pino({
  level: env.logLevel,
  redact: {
    paths: ["req.headers.authorization", "req.headers.cookie", 'res.headers["set-cookie"]'],
    censor: "[redacted]",
  },
});

const prisma = createPrismaClient(env.databaseUrl);
const host = hostname();
const workerId = makeWorkerId(host, randomBytes(4).toString("hex"));
const details = { pid: process.pid, hostname: host };

/**
 * classifyDatabaseError returns a one-line message with passwords masked. The raw error is never
 * logged: its text may carry the connection string.
 */
const reason = (error: unknown): string => classifyDatabaseError(error).message;

const heartbeat = createHeartbeatLoop({
  beat: () => recordHeartbeat(prisma, { workerId, details }),
  onError: (error, failures) =>
    log.warn({ workerId, failures, reason: reason(error) }, "heartbeat failed, will try again"),
  onRecovered: (previousFailures) =>
    log.info({ workerId, previousFailures }, "heartbeat is working again"),
});

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ workerId, signal }, "shutting down");
  // If the database refuses to answer, leave anyway: the orchestrator would kill us soon after.
  const force = setTimeout(() => {
    log.error({ workerId }, "graceful shutdown timed out, exiting");
    process.exit(1);
  }, SHUTDOWN_GRACE_MS);
  force.unref();

  await heartbeat.stop();
  try {
    await removeHeartbeat(prisma, workerId);
  } catch (error) {
    // Not fatal: the row simply ages out, and after 30 seconds the API reports the worker as down.
    log.warn({ workerId, reason: reason(error) }, "could not remove the heartbeat row");
  }
  try {
    await prisma.$disconnect();
  } catch (error) {
    log.error({ workerId, reason: reason(error) }, "error while shutting down");
    process.exit(1);
  }
  log.info({ workerId }, "worker stopped");
  process.exit(0);
}

// Registered before the first beat, so a signal during startup is handled too.
process.on("SIGTERM", (signal) => void shutdown(signal));
process.on("SIGINT", (signal) => void shutdown(signal));

try {
  await heartbeat.start();
  if (!shuttingDown) {
    log.info({ workerId, intervalMs: HEARTBEAT_INTERVAL_MS }, "worker started");
  }
} catch (error) {
  // Cannot reach the database, wrong password, or a login without the right to write the table.
  // Exit so it is seen, instead of looking healthy while writing nothing. (If we are already shutting
  // down, the shutdown path owns the exit.)
  if (!shuttingDown) {
    log.fatal({ workerId, reason: reason(error) }, "could not write the first heartbeat");
    await prisma.$disconnect().catch(() => undefined);
    process.exit(1);
  }
}
