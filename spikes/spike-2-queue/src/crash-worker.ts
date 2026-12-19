// Spike 2B (T0b.10): the child process that gets SIGKILLed. Run by src/process.ts, never by hand.
//
// It claims one job, makes one committed write, tells the test, and then waits forever. Which write
// depends on SPIKE_2_CRASH_AT: a PARTIAL one (a row that is not the business effect) or the business
// EFFECT itself (the at-least-once window: effect applied, job not yet completed). The test kills
// it with SIGKILL, so no shutdown code, no
// `finally` and no pg-boss `fail` ever runs: exactly what an OOM kill or a pulled plug looks like
// to the database. The job is left `active` until it expires and the supervisor returns it.
import { createSpikePrismaClient } from "./db.js";
import { applyEffectOnce, parseOrderPayload, writePartial } from "./handlers.js";
import { createBoss } from "./queue.js";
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
const { boss } = createBoss(config.value.databaseUrl, 2);
boss.on("error", (error) => {
  console.error("pg-boss error:", error.message);
});

// The test created the queue already. start() only connects and checks the schema.
await boss.start();
await boss.work<unknown>(
  config.value.queue,
  { pollingIntervalSeconds: 0.5, batchSize: 1 },
  async (jobs) => {
    for (const job of jobs) {
      const payload = parseOrderPayload(job.data);
      if (!payload.ok) throw new Error(payload.reason);

      const { ref } = payload.value;
      if (config.value.crashAt === "partial_write") {
        await writePartial(prisma, ref);
        process.stdout.write(
          `${formatWorkerEvent({ event: "partial-written", ref, jobId: job.id })}\n`,
        );
      } else {
        await applyEffectOnce(prisma, ref);
        process.stdout.write(
          `${formatWorkerEvent({ event: "effect-written", ref, jobId: job.id })}\n`,
        );
      }
      await new Promise<never>(() => undefined); // never settles: only SIGKILL ends this
    }
  },
);
process.stdout.write(`${formatWorkerEvent({ event: "started" })}\n`);
