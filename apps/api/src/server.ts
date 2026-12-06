import { classifyDatabaseError, createPrismaClient, listRecords, pingDatabase } from "@parity/db";
import { buildApp } from "./app.js";
import { describeApiEnvError, parseApiEnv } from "./config.js";

// The process entry point: read the environment, build the app, listen, and shut down cleanly.
// Everything that decides behaviour lives in app.ts, so tests never start a server.

const SHUTDOWN_GRACE_MS = 10_000;

const parsed = parseApiEnv(process.env);
if (!parsed.ok) {
  // The logger does not exist yet, so this one goes straight to stderr.
  for (const error of parsed.errors) console.error(describeApiEnvError(error));
  process.exit(1);
}
const env = parsed.value;

const prisma = createPrismaClient(env.databaseUrl);

const app = buildApp({
  logger: { level: env.logLevel },
  allowUnauthenticatedDev: env.allowUnauthenticatedDev,
  recordsRepository: { list: (input) => listRecords(prisma, input) },
  readiness: [
    {
      name: "database",
      check: async () => {
        try {
          await pingDatabase(prisma);
        } catch (error) {
          // classifyDatabaseError returns a one-line message with passwords masked. The original
          // error is not attached as `cause` on purpose: its text may carry a connection string.
          // eslint-disable-next-line preserve-caught-error
          throw new Error(classifyDatabaseError(error).message);
        }
      },
    },
  ],
});

app.addHook("onClose", async () => {
  await prisma.$disconnect();
});

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, "shutting down");
  // If a connection refuses to end, leave anyway: the orchestrator would kill us soon after.
  const force = setTimeout(() => {
    app.log.error("graceful shutdown timed out, exiting");
    process.exit(1);
  }, SHUTDOWN_GRACE_MS);
  force.unref();
  try {
    await app.close();
    process.exit(0);
  } catch (error) {
    app.log.error({ err: error }, "error while shutting down");
    process.exit(1);
  }
}

process.on("SIGTERM", (signal) => void shutdown(signal));
process.on("SIGINT", (signal) => void shutdown(signal));

try {
  await app.listen({ host: env.host, port: env.port });
} catch (error) {
  app.log.fatal({ err: error }, "could not start");
  process.exit(1);
}
