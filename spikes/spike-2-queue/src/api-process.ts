// Spike 2C (T0b.11), scenario 9: the API as its own operating-system process. Run by src/proc.ts,
// never by hand. Send-only pg-boss, the webhook stand-in, an ephemeral port. It logs in as
// recon_api_login, so everything it does is limited to what that role may do.
import { buildWebhookApp } from "./burst.js";
import { createSpikePrismaClient } from "./db.js";
import { createBossForMode } from "./queue.js";
import {
  STOP_COMMAND,
  describeProcConfigError,
  formatProcEvent,
  parseProcEnv,
  type ProcEvent,
} from "./proc-protocol.js";
import { createInterface } from "node:readline";

const emit = (event: ProcEvent): void => {
  process.stdout.write(`${formatProcEvent(event)}\n`);
};

const config = parseProcEnv(process.env);
if (!config.ok) {
  console.error(describeProcConfigError(config.error));
  process.exit(2);
}
const { databaseUrl, queue, prismaPool, bossPool } = config.value;

const prisma = createSpikePrismaClient(databaseUrl, prismaPool, "spike2-api-prisma");
const { boss } = createBossForMode("send_only", databaseUrl, {
  poolSize: bossPool,
  applicationName: "spike2-api-boss",
});
boss.on("error", (error) => emit({ event: "error", message: error.message }));

const app = buildWebhookApp({ prisma, boss, queue });

async function main(): Promise<void> {
  await boss.start();
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("no TCP address");
  emit({ event: "listening", port: address.port });

  createInterface({ input: process.stdin }).on("line", (line) => {
    if (line.trim() !== STOP_COMMAND) return;
    void (async () => {
      await app.close();
      await boss.stop({ graceful: true });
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
