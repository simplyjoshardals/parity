// Spike 2C (T0b.11), scenario 9: the worker as its own operating-system process. Run by
// src/proc.ts, never by hand. pg-boss in worker mode (runs jobs, supervises, never migrates),
// logging in as recon_worker_login. The handler is the 2B one: one idempotent effect per ref.
import { createInterface } from "node:readline";
import { createSpikePrismaClient } from "./db.js";
import { createOrderHandler } from "./handlers.js";
import { createBossForMode } from "./queue.js";
import {
  STOP_COMMAND,
  describeProcConfigError,
  formatProcEvent,
  parseProcEnv,
  type ProcEvent,
} from "./proc-protocol.js";

const emit = (event: ProcEvent): void => {
  process.stdout.write(`${formatProcEvent(event)}\n`);
};

const config = parseProcEnv(process.env);
if (!config.ok) {
  console.error(describeProcConfigError(config.error));
  process.exit(2);
}
const { databaseUrl, queue, prismaPool, bossPool } = config.value;

const prisma = createSpikePrismaClient(databaseUrl, prismaPool, "spike2-worker-prisma");
const { boss } = createBossForMode("worker", databaseUrl, {
  poolSize: bossPool,
  applicationName: "spike2-worker-boss",
  tuning: { superviseIntervalSeconds: 5, monitorIntervalSeconds: 5 },
});
boss.on("error", (error) => emit({ event: "error", message: error.message }));

async function main(): Promise<void> {
  // The owner-run provisioning step created the queue already. start() only connects and checks
  // the schema version: a worker never creates a queue (it has no right to).
  await boss.start();
  await boss.work(queue, { pollingIntervalSeconds: 0.5, batchSize: 1 }, createOrderHandler(prisma));
  emit({ event: "ready" });

  createInterface({ input: process.stdin }).on("line", (line) => {
    if (line.trim() !== STOP_COMMAND) return;
    void (async () => {
      await boss.stop({ graceful: true, timeout: 10_000 });
      await prisma.$disconnect();
      emit({ event: "stopped" });
      process.exit(0);
    })();
  });
}

main().catch((error: unknown) => {
  emit({ event: "error", message: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
