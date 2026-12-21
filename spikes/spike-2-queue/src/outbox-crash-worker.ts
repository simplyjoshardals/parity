// Spike 2D (T0b.12): the outbox's version of src/crash-worker.ts. Run by src/process.ts, never by
// hand. It claims one row with a short lease, makes one committed write, tells the test, and waits
// forever. The test kills it with SIGKILL, so no `finally` and no `fail` ever runs: the row is left
// `claimed` until its lease runs out and a reaper takes it back. The environment is the same as
// the pg-boss crash worker's: the "queue" variable names the outbox topic.
import { createSpikePrismaClient } from "./db.js";
import { applyEffectOnce, parseOrderPayload, writePartial } from "./handlers.js";
import { claimBatch } from "./outbox-relay.js";
import { OUTBOX_CRASH_LEASE_SECONDS } from "./outbox-policy.js";
import {
  describeCrashWorkerConfigError,
  formatWorkerEvent,
  parseCrashWorkerEnv,
} from "./worker-protocol.js";

const config = parseCrashWorkerEnv(process.env);
if (!config.ok) {
  console.error(describeCrashWorkerConfigError(config.error));
  process.exit(2);
}

const prisma = createSpikePrismaClient(config.value.databaseUrl, 2);
process.stdout.write(`${formatWorkerEvent({ event: "started" })}\n`);

for (;;) {
  const claimed = await claimBatch(prisma, config.value.queue, {
    leaseSeconds: OUTBOX_CRASH_LEASE_SECONDS,
    batchSize: 1,
  });
  if (!claimed.ok) {
    console.error(`claim failed: ${claimed.error.kind}`);
    process.exit(3);
  }
  const row = claimed.rows[0];
  if (row === undefined) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    continue;
  }

  const payload = parseOrderPayload(row.payload);
  if (!payload.ok) {
    console.error(payload.reason);
    process.exit(4);
  }
  const { ref } = payload.value;
  if (config.value.crashAt === "partial_write") {
    await writePartial(prisma, ref);
    process.stdout.write(
      `${formatWorkerEvent({ event: "partial-written", ref, jobId: row.id })}\n`,
    );
  } else {
    await applyEffectOnce(prisma, ref);
    process.stdout.write(`${formatWorkerEvent({ event: "effect-written", ref, jobId: row.id })}\n`);
  }
  await new Promise<never>(() => undefined); // never settles: only SIGKILL ends this
}
