// Database tests for Spike 2: part 2A (T0b.9, atomic enqueue with pg-boss and Prisma) and part 2B
// (T0b.10, crash, retry, dead letter and duplicates). They need SPIKE_2_DATABASE_URL (a throwaway
// database named recon_spike2, see docs/SETUP.md, "Spike 2") and skip themselves without it. One
// file for these two parts, because every run drops and rebuilds the pgboss schema and the spike
// tables. Part 2C (T0b.11) is in spike-2c.db.test.ts, which does the same: the two files can only
// share the database because `test:db` passes --no-file-parallelism, so never run them in parallel.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  countEffects,
  countJobsById,
  countJobsByRef,
  countOrders,
  countPartialWrites,
  jobState,
  listJobs,
} from "../src/audit.js";
import { retryDelayWindow, type RetryPolicy } from "../src/backoff.js";
import { createSpikePrismaClient, type PrismaClient } from "../src/db.js";
import { createOrderWithJob, createOrderWithUnenlistedJob } from "../src/enqueue.js";
import { describeSpikeDatabaseUrlError, parseSpikeDatabaseUrl } from "../src/env.js";
import { createOrderHandler, type AttemptInfo, type HandlerHooks } from "../src/handlers.js";
import { spawnCrashWorker } from "../src/process.js";
import {
  QUEUE_NAME,
  createBoss,
  startBoss,
  type BossHandle,
  type QueueSpec,
} from "../src/queue.js";
import { requeueDeadLetter } from "../src/requeue.js";
import {
  clearData,
  clearScenarioData,
  dropBossSchema,
  prepareBusinessTable,
  prepareEffectTables,
} from "../src/setup.js";

function readUrl(): string | undefined {
  const raw = process.env["SPIKE_2_DATABASE_URL"];
  if (raw === undefined || raw.trim() === "") return undefined; // the tests skip themselves
  const parsed = parseSpikeDatabaseUrl(raw);
  if (!parsed.ok) throw new Error(describeSpikeDatabaseUrlError(parsed.error));
  return parsed.url;
}

const url = readUrl();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe.skipIf(url === undefined)("Spike 2A against a real database", () => {
  let prisma: PrismaClient;
  let handle: BossHandle;
  let counter = 0;
  const nextRef = (): string => `order-${Date.now()}-${(counter += 1)}`;

  beforeAll(async () => {
    prisma = createSpikePrismaClient(url ?? "");
    await dropBossSchema(prisma); // a clean install of pg-boss every run
    await prepareBusinessTable(prisma);
    handle = createBoss(url ?? "");
    await startBoss(handle.boss);
  }, 60_000);

  afterAll(async () => {
    await handle?.boss.stop({ graceful: false });
    await prisma?.$disconnect();
  }, 30_000);

  beforeEach(async () => {
    await clearData(prisma, QUEUE_NAME);
  });

  it("commit: the row and the job both exist, and the payload round-trips", async () => {
    const ref = nextRef();
    const result = await createOrderWithJob(prisma, handle.boss, { ref });
    if (!result.ok) throw new Error(`expected success, got ${result.error.kind}`);

    expect(result.orderId).toMatch(UUID);
    expect(result.jobId).toMatch(UUID);
    expect(await countOrders(prisma, ref)).toBe(1);
    expect(await countJobsById(prisma, QUEUE_NAME, result.jobId)).toBe(1);
    expect(await countJobsByRef(prisma, QUEUE_NAME, ref)).toBe(1);
    expect(await jobState(prisma, QUEUE_NAME, result.jobId)).toBe("created");

    const job = await handle.boss.getJobById<{ ref: string }>(QUEUE_NAME, result.jobId);
    expect(job?.data).toEqual({ ref });
  });

  it("rollback after send: neither the row nor the job exists", async () => {
    const ref = nextRef();
    let sentJobId: string | undefined;
    const result = await createOrderWithJob(
      prisma,
      handle.boss,
      { ref },
      {
        afterSend: (jobId) => {
          sentJobId = jobId;
          throw new Error("boom after send");
        },
      },
    );

    expect(result).toEqual({
      ok: false,
      error: { kind: "transaction_failed", message: "boom after send" },
    });
    // The hook ran, so a job id really was handed out inside the transaction.
    expect(sentJobId).toMatch(UUID);
    expect(await countOrders(prisma, ref)).toBe(0);
    expect(await countJobsById(prisma, QUEUE_NAME, sentJobId ?? "")).toBe(0);
    expect(await countJobsByRef(prisma, QUEUE_NAME, ref)).toBe(0);
  });

  it("enqueue failure: when send fails, the business row is rolled back with it", async () => {
    const ref = nextRef();
    const result = await createOrderWithJob(
      prisma,
      handle.boss,
      { ref },
      { queue: "spike2-queue-that-was-never-created" },
    );

    // pg-boss refuses a send to a queue that was never created (createQueue), by throwing.
    expect(result).toMatchObject({
      ok: false,
      error: { kind: "enqueue_failed", message: expect.stringContaining("does not exist") },
    });
    expect(await countOrders(prisma, ref)).toBe(0);
    expect(await countJobsByRef(prisma, "spike2-queue-that-was-never-created", ref)).toBe(0);
  });

  it("business failure first: a duplicate ref aborts before any second job exists", async () => {
    const ref = nextRef();
    const first = await createOrderWithJob(prisma, handle.boss, { ref });
    expect(first.ok).toBe(true);

    const second = await createOrderWithJob(prisma, handle.boss, { ref });
    expect(second).toEqual({ ok: false, error: { kind: "duplicate_ref" } });
    expect(await countOrders(prisma, ref)).toBe(1);
    expect(await countJobsByRef(prisma, QUEUE_NAME, ref)).toBe(1);
  });

  it("visibility: nothing is visible from another connection until commit", async () => {
    const ref = nextRef();
    const seenInside: { orders: number; jobs: number }[] = [];
    const result = await createOrderWithJob(
      prisma,
      handle.boss,
      { ref },
      {
        afterSend: async () => {
          // Prisma's pool hands this query to a different connection than the transaction's.
          seenInside.push({
            orders: await countOrders(prisma, ref),
            jobs: await countJobsByRef(prisma, QUEUE_NAME, ref),
          });
        },
      },
    );

    expect(result.ok).toBe(true);
    expect(seenInside).toEqual([{ orders: 0, jobs: 0 }]);
    expect(await countOrders(prisma, ref)).toBe(1);
    expect(await countJobsByRef(prisma, QUEUE_NAME, ref)).toBe(1);
  });

  it("negative control: a send WITHOUT the db option leaves an orphan job after rollback", async () => {
    const ref = nextRef();
    const { jobId } = await createOrderWithUnenlistedJob(
      prisma,
      handle.boss,
      { ref },
      { rollbackAfterSend: true },
    );

    expect(jobId).toMatch(UUID);
    expect(await countOrders(prisma, ref)).toBe(0); // the row rolled back...
    expect(await countJobsById(prisma, QUEUE_NAME, jobId ?? "")).toBe(1); // ...the job did not
  });

  it("pg-boss emitted no error events during the run", () => {
    expect(handle.errors.map((error) => error.message)).toEqual([]);
  });
});
// ---------------------------------------------------------------------------------------------
// Part 2B (T0b.10). Scenarios 3 to 5 of ARCHITECTURE.md section 9, Spike 2.
// ---------------------------------------------------------------------------------------------

const spikeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The retry settings of the queue the scenario 4 tests use. Also what the backoff check reads. */
const RETRY_POLICY: RetryPolicy & { readonly retryLimit: number } = {
  retryLimit: 2,
  retryDelay: 1,
  retryBackoff: true,
  retryDelayMax: 30,
};

const Q_CRASH = "spike2b-crash";
const Q_RETRY = "spike2b-retry";
const Q_RETRY_DEAD = "spike2b-retry-dead";
const Q_REQUEUE = "spike2b-requeue";
const Q_REQUEUE_DEAD = "spike2b-requeue-dead";
const Q_STANDARD = "spike2b-standard";
const Q_SHORT = "spike2b-short";
const Q_IDEMPOTENT = "spike2b-idempotent";

const QUEUES_2B: readonly QueueSpec[] = [
  // Expiry of 2 seconds (the minimum is 1) so a killed worker's job comes back quickly.
  { name: Q_CRASH, options: { retryLimit: 2, expireInSeconds: 2 } },
  { name: Q_RETRY_DEAD },
  {
    name: Q_RETRY,
    options: {
      retryLimit: RETRY_POLICY.retryLimit,
      retryDelay: RETRY_POLICY.retryDelay,
      retryBackoff: RETRY_POLICY.retryBackoff,
      ...(RETRY_POLICY.retryDelayMax === undefined
        ? {}
        : { retryDelayMax: RETRY_POLICY.retryDelayMax }),
      deadLetter: Q_RETRY_DEAD,
    },
  },
  { name: Q_REQUEUE_DEAD },
  { name: Q_REQUEUE, options: { retryLimit: 0, deadLetter: Q_REQUEUE_DEAD } },
  { name: Q_STANDARD },
  { name: Q_SHORT, options: { policy: "short" } },
  { name: Q_IDEMPOTENT, options: { retryLimit: 2, retryDelay: 1 } },
];
const QUEUE_NAMES_2B = QUEUES_2B.map((queue) => queue.name);

/** Polls until `read` returns something other than undefined, or fails with a message naming `what`. */
async function waitFor<T>(
  what: string,
  read: () => Promise<T | undefined>,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline)
      throw new Error(`timed out after ${String(timeoutMs)} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe.skipIf(url === undefined)("Spike 2B against a real database", () => {
  let prisma: PrismaClient;
  let handle: BossHandle;
  let counter = 0;
  const nextRef = (): string => `evt-${Date.now()}-${(counter += 1)}`;
  const workedQueues = new Set<string>();

  /** Starts an ordinary (non-transactional) worker, the design of ARCHITECTURE.md 3.7. */
  async function startWorker(queue: string, hooks: HandlerHooks = {}): Promise<void> {
    workedQueues.add(queue);
    await handle.boss.work<unknown>(
      queue,
      { pollingIntervalSeconds: 0.5, batchSize: 1 },
      createOrderHandler(prisma, hooks),
    );
  }

  /** Sends a plain job. Atomic enqueue was proved in 2A, so these tests do not repeat it. */
  async function sendJob(queue: string, ref: string): Promise<string> {
    const id = await handle.boss.send(queue, { ref });
    if (id === null) throw new Error("send returned no job id");
    return id;
  }

  /** Waits for a job to reach `state` and returns its row. */
  async function waitForState(queue: string, ref: string, state: string, timeoutMs = 20_000) {
    return waitFor(
      `${queue} job of ${ref} to be ${state}`,
      async () => {
        const rows = await listJobs(prisma, queue, ref);
        return rows.find((row) => row.state === state);
      },
      timeoutMs,
    );
  }

  /** Forces a job into the dead-letter queue the fast way: fetch it and fail it (retryLimit 0). */
  async function deadLetterOne(ref: string): Promise<{ sourceId: string; deadId: string }> {
    const sourceId = await sendJob(Q_REQUEUE, ref);
    const fetched = await handle.boss.fetch(Q_REQUEUE);
    expect(fetched.map((job) => job.id)).toEqual([sourceId]);
    await handle.boss.fail(Q_REQUEUE, sourceId, { message: "forced failure" });
    const dead = await waitFor(
      `the dead-letter copy of ${ref}`,
      async () => (await listJobs(prisma, Q_REQUEUE_DEAD, ref))[0],
    );
    return { sourceId, deadId: dead.id };
  }

  beforeAll(async () => {
    prisma = createSpikePrismaClient(url ?? "");
    await dropBossSchema(prisma);
    await prepareBusinessTable(prisma);
    await prepareEffectTables(prisma);
    // One-second supervisor: expiry, retry and dead-letter moves happen at its pace (default 60 s).
    handle = createBoss(url ?? "", 6, { superviseIntervalSeconds: 1, monitorIntervalSeconds: 1 });
    await startBoss(handle.boss, QUEUES_2B);
  }, 60_000);

  afterAll(async () => {
    await handle?.boss.stop({ graceful: false });
    await prisma?.$disconnect();
  }, 30_000);

  beforeEach(async () => {
    await clearScenarioData(prisma, QUEUE_NAMES_2B);
  });

  afterEach(async () => {
    for (const queue of workedQueues) await handle.boss.offWork(queue);
    workedQueues.clear();
  });

  // ---- Scenario 3: crash mid-job ------------------------------------------------------------

  it("scenario 3, crash: SIGKILL after a partial write; the job returns after expiry and the effect lands once", async () => {
    const ref = nextRef();
    const jobId = await sendJob(Q_CRASH, ref);
    const worker = spawnCrashWorker({
      spikeRoot,
      databaseUrl: url ?? "",
      queue: Q_CRASH,
      crashAt: "partial_write",
    });
    try {
      const partial = await worker.waitForEvent("partial-written", 30_000);
      expect(partial).toEqual({ event: "partial-written", ref, jobId });

      // The child holds the job and has written something that is not the effect.
      expect(await countPartialWrites(prisma, ref)).toBe(1);
      expect(await countEffects(prisma, ref)).toBe(0);
      expect((await listJobs(prisma, Q_CRASH, ref)).map((row) => row.state)).toEqual(["active"]);

      const killedAt = Date.now();
      const exit = await worker.kill();
      expect(exit.signal).toBe("SIGKILL"); // killed by the signal, so no shutdown code could run

      // Nobody called fail(). Only expiry plus the supervisor can bring the job back.
      const returned = await waitForState(Q_CRASH, ref, "retry");
      console.info(
        `[2B] SIGKILL to job back in 'retry': ${String(Date.now() - killedAt)} ms (expireInSeconds 2, supervisor 1 s)`,
      );
      expect(returned.id).toBe(jobId);
      expect(await countEffects(prisma, ref)).toBe(0); // still nothing: the dead worker never finished

      // A healthy worker picks it up. This is the retry.
      const attempts: AttemptInfo[] = [];
      const applied: boolean[] = [];
      await startWorker(Q_CRASH, {
        onAttempt: (info) => attempts.push(info),
        afterEffect: (info) => {
          applied.push(info.applied);
        },
      });
      const done = await waitForState(Q_CRASH, ref, "completed");

      expect(done).toMatchObject({ id: jobId, retryCount: 1 });
      expect(attempts.map((attempt) => attempt.retryCount)).toEqual([1]);
      expect(applied).toEqual([true]);
      expect(await countEffects(prisma, ref)).toBe(1); // applied once, by the retry
      expect(await countPartialWrites(prisma, ref)).toBe(1); // the dead worker's row is still the only one
      expect(await listJobs(prisma, Q_CRASH, ref)).toHaveLength(1); // no lost job, no extra job
    } finally {
      await worker.kill();
    }
  }, 90_000);

  it("scenario 3, crash after the effect: SIGKILL once the effect is written; the retry finds it applied and does not repeat it", async () => {
    // The at-least-once window: the effect is committed but the job was never marked complete. The
    // idempotency key is the only thing that stops the retry from applying it a second time.
    const ref = nextRef();
    const jobId = await sendJob(Q_CRASH, ref);
    const worker = spawnCrashWorker({
      spikeRoot,
      databaseUrl: url ?? "",
      queue: Q_CRASH,
      crashAt: "after_effect",
    });
    try {
      expect(await worker.waitForEvent("effect-written", 30_000)).toEqual({
        event: "effect-written",
        ref,
        jobId,
      });
      expect(await countEffects(prisma, ref)).toBe(1);
      expect((await listJobs(prisma, Q_CRASH, ref)).map((row) => row.state)).toEqual(["active"]);

      expect((await worker.kill()).signal).toBe("SIGKILL");
      await waitForState(Q_CRASH, ref, "retry");

      const applied: boolean[] = [];
      await startWorker(Q_CRASH, {
        afterEffect: (info) => {
          applied.push(info.applied);
        },
      });
      const done = await waitForState(Q_CRASH, ref, "completed");

      expect(done).toMatchObject({ id: jobId, retryCount: 1 });
      expect(applied).toEqual([false]); // the retry ran, found the effect already there, and skipped it
      expect(await countEffects(prisma, ref)).toBe(1);
      expect(await listJobs(prisma, Q_CRASH, ref)).toHaveLength(1);
    } finally {
      await worker.kill();
    }
  }, 90_000);

  // ---- Scenario 4: failure, retry, backoff, dead letter, manual requeue ----------------------

  it("scenario 4, retry: a handler that always throws gets 3 attempts with backoff gaps, then the job is dead-lettered", async () => {
    const ref = nextRef();
    const attempts: AttemptInfo[] = [];
    await startWorker(Q_RETRY, {
      onAttempt: (info) => attempts.push(info),
      beforeEffect: () => {
        throw new Error("always fails");
      },
    });
    const jobId = await sendJob(Q_RETRY, ref);

    const failed = await waitForState(Q_RETRY, ref, "failed", 30_000);
    expect(failed).toMatchObject({ id: jobId, retryCount: RETRY_POLICY.retryLimit });

    // retryLimit 2 means the first attempt plus two retries.
    expect(attempts.map((attempt) => attempt.retryCount)).toEqual([0, 1, 2]);

    // Every gap lies inside the window the documented backoff formula allows. The upper bound adds
    // the worker's poll interval (0.5 s) and some slack for the supervisor and a busy machine.
    const gapsSeconds: number[] = [];
    for (let retry = 1; retry <= RETRY_POLICY.retryLimit; retry += 1) {
      const before = attempts[retry - 1];
      const after = attempts[retry];
      if (!before || !after) throw new Error("missing attempt");
      const gap = (after.at - before.at) / 1000;
      gapsSeconds.push(gap);
      const window = retryDelayWindow(RETRY_POLICY, retry);
      if (!window.ok) throw new Error(window.error.reason);
      expect(gap).toBeGreaterThanOrEqual(window.window.minSeconds - 0.1);
      expect(gap).toBeLessThanOrEqual(window.window.maxSeconds + 2.5);
    }
    console.info(
      `[2B] backoff gaps (s): ${gapsSeconds.map((gap) => gap.toFixed(2)).join(", ")} (windows [1,2] and [2,4])`,
    );

    // The dead-letter queue got exactly one copy, with the facts an operator needs.
    const dead = await waitFor(
      "the dead-letter copy",
      async () => (await listJobs(prisma, Q_RETRY_DEAD, ref))[0],
    );
    const copy = await handle.boss.getJobById<{ ref: string }>(Q_RETRY_DEAD, dead.id);
    expect(copy).toMatchObject({
      data: { ref },
      state: "created",
      sourceName: Q_RETRY,
      sourceId: jobId,
      sourceRetryCount: RETRY_POLICY.retryLimit,
    });
    expect(JSON.stringify(copy?.sourceOutput)).toContain("always fails");
    expect(await listJobs(prisma, Q_RETRY_DEAD, ref)).toHaveLength(1);
    expect(await countEffects(prisma, ref)).toBe(0); // it never succeeded, so nothing was applied
  }, 60_000);

  it("scenario 4, retry: a handler that throws twice and then succeeds is not dead-lettered", async () => {
    const ref = nextRef();
    const attempts: AttemptInfo[] = [];
    await startWorker(Q_RETRY, {
      onAttempt: (info) => attempts.push(info),
      beforeEffect: (info) => {
        if (info.retryCount < 2) throw new Error(`transient failure ${String(info.retryCount)}`);
      },
    });
    const jobId = await sendJob(Q_RETRY, ref);

    const done = await waitForState(Q_RETRY, ref, "completed", 30_000);
    expect(done).toMatchObject({ id: jobId, retryCount: 2 });
    expect(attempts.map((attempt) => attempt.retryCount)).toEqual([0, 1, 2]);
    expect(await countEffects(prisma, ref)).toBe(1);
    expect(await listJobs(prisma, Q_RETRY_DEAD, ref)).toEqual([]);
  }, 60_000);

  it("scenario 4, manual requeue: requeueDeadLetter sends one new job, cancels the copy, and the effect lands once", async () => {
    const ref = nextRef();
    const { sourceId, deadId } = await deadLetterOne(ref);

    const result = await requeueDeadLetter(prisma, handle.boss, {
      deadLetterQueue: Q_REQUEUE_DEAD,
      sourceQueue: Q_REQUEUE,
      deadJobId: deadId,
    });
    if (!result.ok) throw new Error(`expected a requeue, got ${result.error.kind}`);
    expect(result.newJobId).not.toBe(sourceId);

    // One failed original, one new job waiting, and the dead-letter copy is cancelled.
    expect(await listJobs(prisma, Q_REQUEUE, ref)).toEqual([
      { id: sourceId, state: "failed", retryCount: 0 },
      { id: result.newJobId, state: "created", retryCount: 0 },
    ]);
    expect((await listJobs(prisma, Q_REQUEUE_DEAD, ref)).map((row) => row.state)).toEqual([
      "cancelled",
    ]);

    await startWorker(Q_REQUEUE);
    await waitFor("the requeued job to complete", async () =>
      (await listJobs(prisma, Q_REQUEUE, ref)).find(
        (row) => row.id === result.newJobId && row.state === "completed",
      ),
    );
    expect(await countEffects(prisma, ref)).toBe(1);

    // Pressing requeue twice is refused, not repeated.
    const again = await requeueDeadLetter(prisma, handle.boss, {
      deadLetterQueue: Q_REQUEUE_DEAD,
      sourceQueue: Q_REQUEUE,
      deadJobId: deadId,
    });
    expect(again).toEqual({ ok: false, error: { kind: "wrong_state", state: "cancelled" } });
  }, 60_000);

  it("scenario 4, manual requeue: two requeues at the same moment, exactly one wins", async () => {
    const ref = nextRef();
    const { sourceId, deadId } = await deadLetterOne(ref);
    const params = { deadLetterQueue: Q_REQUEUE_DEAD, sourceQueue: Q_REQUEUE, deadJobId: deadId };

    const results = await Promise.all([
      requeueDeadLetter(prisma, handle.boss, params),
      requeueDeadLetter(prisma, handle.boss, params),
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    const loser = results.find((result) => !result.ok);
    expect(loser).toMatchObject({
      ok: false,
      error: { kind: expect.stringMatching(/^(wrong_state|requeue_failed)$/) },
    });
    const rows = await listJobs(prisma, Q_REQUEUE, ref);
    expect(rows.map((row) => row.state).sort()).toEqual(["created", "failed"]); // one new job, never two
    expect(rows.some((row) => row.id === sourceId && row.state === "failed")).toBe(true);
  }, 60_000);

  it("scenario 4, manual requeue: refuses what is not a waiting dead-letter copy of the right queue", async () => {
    const ref = nextRef();
    const { deadId } = await deadLetterOne(ref);
    const base = { deadLetterQueue: Q_REQUEUE_DEAD, sourceQueue: Q_REQUEUE };

    expect(
      await requeueDeadLetter(prisma, handle.boss, { ...base, deadJobId: "not-a-uuid" }),
    ).toEqual({
      ok: false,
      error: { kind: "invalid_id" },
    });
    expect(
      await requeueDeadLetter(prisma, handle.boss, {
        ...base,
        deadJobId: "3b1f0c52-9d8e-4a77-b0a2-6f5d4c3b2a10",
      }),
    ).toEqual({ ok: false, error: { kind: "not_found" } });
    expect(
      await requeueDeadLetter(prisma, handle.boss, {
        ...base,
        sourceQueue: Q_RETRY,
        deadJobId: deadId,
      }),
    ).toEqual({
      ok: false,
      error: { kind: "wrong_source", found: Q_REQUEUE },
    });

    // A job that sits in the dead-letter queue but did not come from a failure.
    const strayId = await sendJob(Q_REQUEUE_DEAD, nextRef());
    expect(await requeueDeadLetter(prisma, handle.boss, { ...base, deadJobId: strayId })).toEqual({
      ok: false,
      error: { kind: "not_dead_letter" },
    });

    // None of the refusals changed anything: the copy is still waiting.
    expect((await listJobs(prisma, Q_REQUEUE_DEAD, ref)).map((row) => row.state)).toEqual([
      "created",
    ]);
  }, 60_000);

  it("scenario 4, negative control: boss.retry() on the failed original leaves the dead-letter copy alive, so the event has two live jobs", async () => {
    const ref = nextRef();
    const { sourceId, deadId } = await deadLetterOne(ref);

    const retried = await handle.boss.retry(Q_REQUEUE, sourceId);
    expect(retried.affected).toBe(1);

    // The original is back in play AND the copy still waits in the dead-letter queue.
    expect((await listJobs(prisma, Q_REQUEUE, ref)).map((row) => row.state)).toEqual(["retry"]);
    expect(await listJobs(prisma, Q_REQUEUE_DEAD, ref)).toEqual([
      { id: deadId, state: "created", retryCount: 0 },
    ]);

    // If both run, the idempotency key is what keeps the effect single.
    const applied: boolean[] = [];
    const hooks: HandlerHooks = {
      afterEffect: (info) => {
        applied.push(info.applied);
      },
    };
    await startWorker(Q_REQUEUE, hooks);
    await startWorker(Q_REQUEUE_DEAD, hooks);
    await waitForState(Q_REQUEUE, ref, "completed");
    await waitForState(Q_REQUEUE_DEAD, ref, "completed");

    expect(applied.slice().sort()).toEqual([false, true]);
    expect(await countEffects(prisma, ref)).toBe(1);
  }, 60_000);

  // ---- Scenario 5: duplicate enqueue ---------------------------------------------------------

  it("scenario 5, dedupe: the same event enqueued twice inside the window creates one job and one row", async () => {
    const eventKey = `event:${nextRef()}`;
    const first = nextRef();
    const second = nextRef();
    // The window is a fixed time slot (see RESULT.md), so a run that straddles the top of the hour
    // would see two jobs. With 3600 s and a test that takes milliseconds, that is about 1 run in 100,000.
    const dedupe = { key: eventKey, windowSeconds: 3600 };

    const one = await createOrderWithJob(
      prisma,
      handle.boss,
      { ref: first },
      { queue: Q_STANDARD, dedupe },
    );
    expect(one.ok).toBe(true);
    const two = await createOrderWithJob(
      prisma,
      handle.boss,
      { ref: second },
      { queue: Q_STANDARD, dedupe },
    );

    // pg-boss answered null; the helper reports it as a duplicate and rolled the second row back.
    expect(two).toEqual({ ok: false, error: { kind: "duplicate_job" } });
    expect(await countOrders(prisma, first)).toBe(1);
    expect(await countOrders(prisma, second)).toBe(0);
    expect(await countJobsByRef(prisma, Q_STANDARD, first)).toBe(1);
    expect(await countJobsByRef(prisma, Q_STANDARD, second)).toBe(0);
  }, 30_000);

  it("scenario 5, finding: on a standard queue a singletonKey WITHOUT a window does not dedupe", async () => {
    const eventKey = `event:${nextRef()}`;
    const first = nextRef();
    const second = nextRef();

    const one = await createOrderWithJob(
      prisma,
      handle.boss,
      { ref: first },
      { queue: Q_STANDARD, dedupe: { key: eventKey } },
    );
    const two = await createOrderWithJob(
      prisma,
      handle.boss,
      { ref: second },
      { queue: Q_STANDARD, dedupe: { key: eventKey } },
    );

    expect(one.ok && two.ok).toBe(true); // both got a job id: the key alone is not a lock
    expect(await countJobsByRef(prisma, Q_STANDARD, first)).toBe(1);
    expect(await countJobsByRef(prisma, Q_STANDARD, second)).toBe(1);
  }, 30_000);

  it("scenario 5, policy short: a key dedupes only while the first job is still waiting", async () => {
    const dedupe = { key: `event:${nextRef()}` };
    const first = nextRef();
    const second = nextRef();
    const third = nextRef();

    expect(
      (await createOrderWithJob(prisma, handle.boss, { ref: first }, { queue: Q_SHORT, dedupe }))
        .ok,
    ).toBe(true);
    expect(
      await createOrderWithJob(prisma, handle.boss, { ref: second }, { queue: Q_SHORT, dedupe }),
    ).toEqual({
      ok: false,
      error: { kind: "duplicate_job" },
    });

    // Once the first job has been picked up (it is active), the same key is accepted again.
    const fetched = await handle.boss.fetch(Q_SHORT);
    expect(fetched).toHaveLength(1);
    expect(
      (await createOrderWithJob(prisma, handle.boss, { ref: third }, { queue: Q_SHORT, dedupe }))
        .ok,
    ).toBe(true);
  }, 30_000);

  it("scenario 5, a malformed dedupe is refused before anything is written", async () => {
    const ref = nextRef();
    const result = await createOrderWithJob(
      prisma,
      handle.boss,
      { ref },
      { queue: Q_STANDARD, dedupe: { key: "  " } },
    );
    expect(result).toMatchObject({ ok: false, error: { kind: "invalid_dedupe" } });
    expect(await countOrders(prisma, ref)).toBe(0);
  }, 30_000);

  it("scenario 5, no dedupe at all: two jobs for one event both run, and the effect still lands once", async () => {
    const ref = nextRef();
    const applied: boolean[] = [];
    await startWorker(Q_IDEMPOTENT, {
      afterEffect: (info) => {
        applied.push(info.applied);
      },
    });
    const a = await sendJob(Q_IDEMPOTENT, ref);
    const b = await sendJob(Q_IDEMPOTENT, ref);
    expect(a).not.toBe(b);

    await waitFor("both jobs to complete", async () => {
      const rows = await listJobs(prisma, Q_IDEMPOTENT, ref);
      return rows.length === 2 && rows.every((row) => row.state === "completed") ? rows : undefined;
    });
    expect(applied.slice().sort()).toEqual([false, true]); // one run applied it, the other was a no-op
    expect(await countEffects(prisma, ref)).toBe(1);
  }, 60_000);

  it("scenario 5, a handler that fails AFTER applying the effect does not apply it twice on retry", async () => {
    const ref = nextRef();
    const applied: boolean[] = [];
    await startWorker(Q_IDEMPOTENT, {
      afterEffect: (info) => {
        applied.push(info.applied);
        if (info.retryCount === 0) throw new Error("fails after the effect was written");
      },
    });
    const jobId = await sendJob(Q_IDEMPOTENT, ref);

    const done = await waitForState(Q_IDEMPOTENT, ref, "completed", 30_000);
    expect(done).toMatchObject({ id: jobId, retryCount: 1 });
    expect(applied).toEqual([true, false]); // the retry found the effect already there
    expect(await countEffects(prisma, ref)).toBe(1);
  }, 60_000);

  it("pg-boss emitted no error events during part 2B", () => {
    expect(handle.errors.map((error) => error.message)).toEqual([]);
  });
});
