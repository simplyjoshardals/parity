// Database tests for Spike 2D (T0b.12): the outbox against pg-boss. Scenarios 2 to 4 of the Spike 2
// plan run on the outbox (atomic enqueue, crash, retry, dead letter, requeue), then the fallback
// (outbox plus a pg-boss relay), then the measurements that go into the ADR. Both paths are measured
// in this one run, on one database, interleaved, so they see the same machine.
//
// They need SPIKE_2_DATABASE_URL (a throwaway database named recon_spike2, see docs/SETUP.md,
// "Spike 2") and skip themselves without it. Like the other two files they drop and rebuild the
// pgboss schema and the spike tables, so they can only share the database because `test:db` passes
// --no-file-parallelism.
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  countEffects,
  countJobsByRef,
  countOrders,
  countPartialWrites,
  listJobs,
} from "../src/audit.js";
import { retryDelayWindow } from "../src/backoff.js";
import { createSpikePrismaClient, type PrismaClient } from "../src/db.js";
import { createOrderWithJob } from "../src/enqueue.js";
import { describeSpikeDatabaseUrlError, parseSpikeDatabaseUrl } from "../src/env.js";
import { createOrderHandler, type AttemptInfo, type HandlerHooks } from "../src/handlers.js";
import {
  OUTBOX_TOPIC,
  clearOutbox,
  createOrderWithOutbox,
  createOrderWithUnenlistedOutbox,
  prepareOutboxTable,
} from "../src/outbox.js";
import {
  countEffectsWithPrefix,
  listOutboxByRef,
  readOutboxRow,
  type OutboxRowView,
} from "../src/outbox-audit.js";
import { createBossRelayHandler } from "../src/outbox-deliver-boss.js";
import { createOutboxOrderHandler } from "../src/outbox-handler.js";
import { OUTBOX_CRASH_LEASE_SECONDS, type OutboxPolicy } from "../src/outbox-policy.js";
import {
  claimBatch,
  completeRow,
  failRow,
  reapExpired,
  requeueDead,
  startOutboxWorker,
  type OutboxEvent,
  type OutboxHandler,
  type OutboxWorker,
} from "../src/outbox-relay.js";
import { spawnCrashWorker } from "../src/process.js";
import { createBoss, startBoss, type BossHandle, type QueueSpec } from "../src/queue.js";
import {
  clearScenarioData,
  dropBossSchema,
  prepareBusinessTable,
  prepareEffectTables,
} from "../src/setup.js";
import { formatTimings, summariseTimings, throughputPerSecond } from "../src/stats.js";

function readUrl(): string | undefined {
  const raw = process.env["SPIKE_2_DATABASE_URL"];
  if (raw === undefined || raw.trim() === "") return undefined; // the tests skip themselves
  const parsed = parseSpikeDatabaseUrl(raw);
  if (!parsed.ok) throw new Error(describeSpikeDatabaseUrlError(parsed.error));
  return parsed.url;
}

const url = readUrl();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const spikeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The same settings as the pg-boss queue of the 2B retry tests, plus the outbox's lease. */
const RETRY_POLICY: OutboxPolicy = {
  retryLimit: 2,
  retryDelay: 1,
  retryBackoff: true,
  retryDelayMax: 30,
  leaseSeconds: 2,
  batchSize: 1,
};
const NO_RETRY_POLICY: OutboxPolicy = { ...RETRY_POLICY, retryLimit: 0, retryDelay: 0 };
const CRASH_POLICY: OutboxPolicy = { ...RETRY_POLICY, retryDelay: 0, retryBackoff: false };

const T_ENQUEUE = "spike2d-enqueue";
const T_CRASH = "spike2d-crash";
const T_RETRY = "spike2d-retry";
const T_REQUEUE = "spike2d-requeue";
const T_OTHER = "spike2d-other";
const T_CLAIM = "spike2d-claim";
const T_RELAY = "spike2d-relay";
const T_LATENCY = "spike2d-latency";
const T_DRAIN = "spike2d-drain";

const Q_RELAY = "spike2d-boss-relay";
const Q_BENCH = "spike2d-boss-bench";
const Q_LATENCY = "spike2d-boss-latency";
const Q_DRAIN = "spike2d-boss-drain";
const QUEUES_2D: readonly QueueSpec[] = [
  { name: Q_RELAY, options: { retryLimit: 2, retryDelay: 1 } },
  { name: Q_BENCH },
  { name: Q_LATENCY },
  { name: Q_DRAIN },
];
const QUEUE_NAMES_2D = QUEUES_2D.map((queue) => queue.name);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Polls until `read` returns something other than undefined, or fails naming `what`. */
async function waitFor<T>(
  what: string,
  read: () => Promise<T | undefined>,
  timeoutMs = 20_000,
  everyMs = 100,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) {
      throw new Error(`timed out after ${String(timeoutMs)} ms waiting for ${what}`);
    }
    await sleep(everyMs);
  }
}

describe.skipIf(url === undefined)("Spike 2D against a real database", () => {
  let prisma: PrismaClient;
  let handle: BossHandle;
  let counter = 0;
  const nextRef = (): string => `ob-${Date.now()}-${(counter += 1)}`;
  const workers: OutboxWorker[] = [];
  const bossQueuesWorked = new Set<string>();

  beforeAll(async () => {
    prisma = createSpikePrismaClient(url ?? "");
    await dropBossSchema(prisma);
    await prepareBusinessTable(prisma);
    await prepareEffectTables(prisma);
    await prepareOutboxTable(prisma);
    handle = createBoss(url ?? "", 6, { superviseIntervalSeconds: 1, monitorIntervalSeconds: 1 });
    await startBoss(handle.boss, QUEUES_2D);
  }, 60_000);

  afterAll(async () => {
    await handle?.boss.stop({ graceful: false });
    await prisma?.$disconnect();
  }, 30_000);

  beforeEach(async () => {
    await clearScenarioData(prisma, QUEUE_NAMES_2D);
    await clearOutbox(prisma);
  });

  afterEach(async () => {
    const started = workers.splice(0);
    await Promise.all(started.map((worker) => worker.stop()));
    // A loop that hit a database error would only show it here. None may.
    for (const worker of started) expect(worker.errors).toEqual([]);
    for (const queue of bossQueuesWorked) await handle.boss.offWork(queue);
    bossQueuesWorked.clear();
    expect(handle.errors).toEqual([]);
  });

  // ---- helpers ---------------------------------------------------------------------------------

  async function enqueue(topic: string, ref: string): Promise<string> {
    const result = await createOrderWithOutbox(prisma, { ref }, { topic });
    if (!result.ok) throw new Error(`enqueue failed: ${result.error.kind}`);
    return result.outboxId;
  }

  function startOutbox(
    topic: string,
    policy: OutboxPolicy,
    handler: OutboxHandler,
    pollIntervalMs = 500,
  ): { worker: OutboxWorker; events: OutboxEvent[] } {
    const events: OutboxEvent[] = [];
    const started = startOutboxWorker(prisma, {
      topic,
      policy,
      handler,
      pollIntervalMs,
      onEvent: (event) => events.push(event),
    });
    if (!started.ok) throw new Error(`worker did not start: ${started.error.kind}`);
    workers.push(started.worker);
    return { worker: started.worker, events };
  }

  async function waitForRow(
    id: string,
    what: string,
    matches: (row: OutboxRowView) => boolean,
    timeoutMs = 20_000,
  ): Promise<OutboxRowView> {
    return waitFor(
      `outbox row ${id} to be ${what}`,
      async () => {
        const row = await readOutboxRow(prisma, id);
        return row !== null && matches(row) ? row : undefined;
      },
      timeoutMs,
    );
  }

  /** Makes a dead row the way the real code does: enqueue, claim, fail with no retries left. */
  async function makeDead(topic: string, ref: string, cause: unknown = new Error("forced")) {
    const id = await enqueue(topic, ref);
    const claimed = await claimBatch(prisma, topic, NO_RETRY_POLICY);
    if (!claimed.ok || claimed.rows[0]?.id !== id) throw new Error("expected to claim the new row");
    const failed = await failRow(prisma, { id, attempts: 1 }, NO_RETRY_POLICY, cause, 0);
    if (!failed.ok || failed.outcome !== "dead") throw new Error("expected the row to go dead");
    return id;
  }

  // ---- Scenario 2: atomic enqueue ---------------------------------------------------------------

  it("scenario 2, commit: the order row and the outbox row both exist, and the payload round-trips", async () => {
    const ref = nextRef();
    const result = await createOrderWithOutbox(prisma, { ref }, { topic: T_ENQUEUE });
    if (!result.ok) throw new Error(`expected success, got ${result.error.kind}`);
    expect(result.orderId).toMatch(UUID);
    expect(result.outboxId).toMatch(UUID);

    expect(await countOrders(prisma, ref)).toBe(1);
    const rows = await listOutboxByRef(prisma, ref);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: result.outboxId,
      topic: T_ENQUEUE,
      state: "pending",
      attempts: 0,
      lastError: null,
    });
    const payload = await prisma.$queryRaw<{ payload: unknown }[]>`
      SELECT payload FROM spike_outbox WHERE id = ${result.outboxId}::uuid`;
    expect(payload[0]?.payload).toEqual({ ref });
  });

  it("scenario 2, rollback: a failure after the outbox insert leaves neither the order row nor the outbox row", async () => {
    const ref = nextRef();
    const result = await createOrderWithOutbox(
      prisma,
      { ref },
      {
        topic: T_ENQUEUE,
        afterInsert: () => {
          throw new Error("boom after the insert");
        },
      },
    );
    expect(result).toMatchObject({
      ok: false,
      error: { kind: "transaction_failed", message: expect.stringContaining("boom") as unknown },
    });
    expect(await countOrders(prisma, ref)).toBe(0);
    expect(await listOutboxByRef(prisma, ref)).toHaveLength(0);
  });

  it("scenario 2, duplicate: a second order with the same ref is refused and leaves exactly one of each", async () => {
    const ref = nextRef();
    expect((await createOrderWithOutbox(prisma, { ref }, { topic: T_ENQUEUE })).ok).toBe(true);
    const second = await createOrderWithOutbox(prisma, { ref }, { topic: T_ENQUEUE });
    expect(second).toEqual({ ok: false, error: { kind: "duplicate_ref" } });
    expect(await countOrders(prisma, ref)).toBe(1);
    expect(await listOutboxByRef(prisma, ref)).toHaveLength(1);
  });

  it("scenario 2, input: a bad topic or an empty ref is refused before anything is written", async () => {
    const ref = nextRef();
    const badTopic = await createOrderWithOutbox(prisma, { ref }, { topic: "no good; DROP" });
    expect(badTopic).toMatchObject({ ok: false, error: { kind: "invalid_topic" } });
    expect(await countOrders(prisma, ref)).toBe(0);

    const emptyRef = await createOrderWithOutbox(prisma, { ref: "  " }, { topic: T_ENQUEUE });
    expect(emptyRef).toMatchObject({ ok: false, error: { kind: "invalid_payload" } });
    expect(await countOrders(prisma, "  ")).toBe(0);
  });

  it("scenario 2, visibility: nobody else can see the outbox row until the transaction commits", async () => {
    const ref = nextRef();
    const seenInside: number[] = [];
    const result = await createOrderWithOutbox(
      prisma,
      { ref },
      {
        topic: T_ENQUEUE,
        // Runs inside the open transaction, on another connection of the pool.
        afterInsert: async () => {
          seenInside.push((await listOutboxByRef(prisma, ref)).length);
          seenInside.push(await countOrders(prisma, ref));
        },
      },
    );
    expect(result.ok).toBe(true);
    expect(seenInside).toEqual([0, 0]);
    expect(await listOutboxByRef(prisma, ref)).toHaveLength(1);
  });

  it("scenario 2, negative control: an insert on another connection survives the rollback, and the check sees it", async () => {
    const ref = nextRef();
    await createOrderWithUnenlistedOutbox(
      prisma,
      { ref },
      { topic: T_ENQUEUE, rollbackAfterInsert: true },
    );
    expect(await countOrders(prisma, ref)).toBe(0); // the business row did roll back
    expect(await listOutboxByRef(prisma, ref)).toHaveLength(1); // the orphan: what the test must catch
  });

  // ---- Scenario 3: crash mid-job ----------------------------------------------------------------

  it("scenario 3, crash: SIGKILL after a partial write; the lease runs out, the row is retried and the effect lands once", async () => {
    const ref = nextRef();
    const outboxId = await enqueue(T_CRASH, ref);
    const child = spawnCrashWorker({
      spikeRoot,
      databaseUrl: url ?? "",
      queue: T_CRASH,
      crashAt: "partial_write",
      script: "src/outbox-crash-worker.ts",
    });
    try {
      expect(await child.waitForEvent("partial-written", 30_000)).toEqual({
        event: "partial-written",
        ref,
        jobId: outboxId,
      });
      expect(await countPartialWrites(prisma, ref)).toBe(1);
      expect(await countEffects(prisma, ref)).toBe(0);
      expect(await readOutboxRow(prisma, outboxId)).toMatchObject({
        state: "claimed",
        attempts: 1,
      });

      const killedAt = Date.now();
      expect((await child.kill()).signal).toBe("SIGKILL"); // no shutdown code could run

      // Nobody called fail(). Nothing changes the row until a worker reaps the expired lease.
      expect(await readOutboxRow(prisma, outboxId)).toMatchObject({
        state: "claimed",
        attempts: 1,
      });

      const attempts: AttemptInfo[] = [];
      const applied: boolean[] = [];
      const { events } = startOutbox(
        T_CRASH,
        CRASH_POLICY,
        createOutboxOrderHandler(prisma, {
          onAttempt: (info) => attempts.push(info),
          afterEffect: (info) => {
            applied.push(info.applied);
          },
        }),
      );
      const done = await waitForRow(outboxId, "done", (row) => row.state === "done");

      const retryClaim = events.find((event) => event.kind === "claimed");
      console.info(
        `[2D] outbox: SIGKILL to the retry's claim: ${String((retryClaim?.at ?? 0) - killedAt)} ms ` +
          `(lease ${String(OUTBOX_CRASH_LEASE_SECONDS)} s, worker polls every 500 ms)`,
      );
      expect(done).toMatchObject({ attempts: 2 });
      expect(attempts.map((attempt) => attempt.retryCount)).toEqual([1]);
      expect(applied).toEqual([true]);
      expect(await countEffects(prisma, ref)).toBe(1);
      expect(await countPartialWrites(prisma, ref)).toBe(1); // the dead worker's row is still the only one
      expect(await listOutboxByRef(prisma, ref)).toHaveLength(1); // no lost row, no extra row
    } finally {
      await child.kill();
    }
  }, 90_000);

  it("scenario 3, crash after the effect: the retry finds the effect applied and does not repeat it", async () => {
    const ref = nextRef();
    const outboxId = await enqueue(T_CRASH, ref);
    const child = spawnCrashWorker({
      spikeRoot,
      databaseUrl: url ?? "",
      queue: T_CRASH,
      crashAt: "after_effect",
      script: "src/outbox-crash-worker.ts",
    });
    try {
      await child.waitForEvent("effect-written", 30_000);
      expect(await countEffects(prisma, ref)).toBe(1);
      expect((await child.kill()).signal).toBe("SIGKILL");

      const applied: boolean[] = [];
      startOutbox(
        T_CRASH,
        CRASH_POLICY,
        createOutboxOrderHandler(prisma, {
          afterEffect: (info) => {
            applied.push(info.applied);
          },
        }),
      );
      await waitForRow(outboxId, "done", (row) => row.state === "done");
      expect(applied).toEqual([false]); // the retry ran and found the effect already there
      expect(await countEffects(prisma, ref)).toBe(1);
    } finally {
      await child.kill();
    }
  }, 90_000);

  it("scenario 3, crash on the last allowed attempt: the row goes dead and is not claimed again", async () => {
    const ref = nextRef();
    const outboxId = await enqueue(T_CRASH, ref);
    const child = spawnCrashWorker({
      spikeRoot,
      databaseUrl: url ?? "",
      queue: T_CRASH,
      crashAt: "partial_write",
      script: "src/outbox-crash-worker.ts",
    });
    try {
      await child.waitForEvent("partial-written", 30_000);
      await child.kill();

      let handlerRuns = 0;
      startOutbox(
        T_CRASH,
        NO_RETRY_POLICY, // retryLimit 0: the crashed attempt was the only one allowed
        createOutboxOrderHandler(prisma, {
          onAttempt: () => {
            handlerRuns += 1;
          },
        }),
      );
      const dead = await waitForRow(outboxId, "dead", (row) => row.state === "dead");
      expect(dead).toMatchObject({ attempts: 1, lastError: "lease expired" });
      expect(dead.finishedAt).not.toBeNull();

      await sleep(1500); // three more polls: a bug here would claim it again
      expect(await readOutboxRow(prisma, outboxId)).toMatchObject({ state: "dead", attempts: 1 });
      expect(handlerRuns).toBe(0);
      expect(await countEffects(prisma, ref)).toBe(0);
    } finally {
      await child.kill();
    }
  }, 90_000);

  it("scenario 3, lease lost: a worker that outruns its lease cannot overwrite the newer attempt", async () => {
    const ref = nextRef();
    const id = await enqueue(T_CLAIM, ref);

    const first = await claimBatch(prisma, T_CLAIM, { leaseSeconds: 1, batchSize: 1 });
    expect(first.ok && first.rows.map((row) => row.attempts)).toEqual([1]);
    await sleep(1200); // the lease ran out while the first worker was still busy

    expect(await reapExpired(prisma, T_CLAIM, 2)).toEqual({ ok: true, returned: 1, dead: 0 });
    const second = await claimBatch(prisma, T_CLAIM, { leaseSeconds: 30, batchSize: 1 });
    expect(second.ok && second.rows.map((row) => row.attempts)).toEqual([2]);

    // The first worker finally finishes or fails. Both are refused and change nothing.
    const stale = { id, attempts: 1 };
    expect(await completeRow(prisma, stale)).toEqual({ ok: false, error: { kind: "lease_lost" } });
    expect(await failRow(prisma, stale, RETRY_POLICY, new Error("late"), 0)).toEqual({
      ok: false,
      error: { kind: "lease_lost" },
    });
    expect(await readOutboxRow(prisma, id)).toMatchObject({ state: "claimed", attempts: 2 });

    expect(await completeRow(prisma, { id, attempts: 2 })).toEqual({ ok: true });
    expect(await readOutboxRow(prisma, id)).toMatchObject({ state: "done", attempts: 2 });
  });

  it("scenario 3, concurrent claims: four claimers over 200 rows get every row exactly once", async () => {
    await prisma.$executeRaw`
      INSERT INTO spike_outbox (topic, payload)
      SELECT ${T_CLAIM}, jsonb_build_object('ref', 'claim-' || g) FROM generate_series(1, 200) AS g`;

    const claimed: string[][] = await Promise.all(
      Array.from({ length: 4 }, async () => {
        const mine: string[] = [];
        for (;;) {
          const result = await claimBatch(prisma, T_CLAIM, { leaseSeconds: 60, batchSize: 10 });
          if (!result.ok) throw new Error(result.error.kind);
          if (result.rows.length === 0) return mine;
          mine.push(...result.rows.map((row) => row.id));
        }
      }),
    );
    const all = claimed.flat();
    expect(all).toHaveLength(200);
    expect(new Set(all).size).toBe(200); // no row went to two claimers
    const attempts = await prisma.$queryRaw<{ attempts: number; n: number }[]>`
      SELECT attempts, count(*)::int AS n FROM spike_outbox WHERE topic = ${T_CLAIM} GROUP BY attempts`;
    expect(attempts).toEqual([{ attempts: 1, n: 200 }]);
  }, 60_000);

  it("scenario 3, SKIP LOCKED: a row someone else has locked is skipped, not waited for", async () => {
    const ids = [
      await enqueue(T_CLAIM, nextRef()),
      await enqueue(T_CLAIM, nextRef()),
      await enqueue(T_CLAIM, nextRef()),
    ];
    const lockedId = ids[0] ?? "";

    let releaseLock: () => void = () => undefined;
    const lockHeld = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    let lockTaken: () => void = () => undefined;
    const taken = new Promise<void>((resolve) => {
      lockTaken = resolve;
    });
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM spike_outbox WHERE id = ${lockedId}::uuid FOR UPDATE`;
      lockTaken();
      await lockHeld;
    });
    await taken;
    try {
      const started = Date.now();
      const result = await claimBatch(prisma, T_CLAIM, { leaseSeconds: 60, batchSize: 10 });
      if (!result.ok) throw new Error(result.error.kind);
      expect(Date.now() - started).toBeLessThan(1000); // it did not wait for the lock
      expect(result.rows.map((row) => row.id).sort()).toEqual(ids.slice(1).sort());
    } finally {
      releaseLock();
      await holder;
    }
    const after = await claimBatch(prisma, T_CLAIM, { leaseSeconds: 60, batchSize: 10 });
    expect(after.ok && after.rows.map((row) => row.id)).toEqual([lockedId]);
  });

  it("claim: bad topic or settings come back as typed errors, not as thrown exceptions", async () => {
    expect(await claimBatch(prisma, "bad topic", { leaseSeconds: 2, batchSize: 1 })).toMatchObject({
      ok: false,
      error: { kind: "invalid_topic" },
    });
    expect(await claimBatch(prisma, T_CLAIM, { leaseSeconds: 0, batchSize: 1 })).toMatchObject({
      ok: false,
      error: { kind: "invalid_policy" },
    });
    expect(await reapExpired(prisma, T_CLAIM, -1)).toMatchObject({
      ok: false,
      error: { kind: "invalid_policy" },
    });
  });

  // ---- Scenario 4: retry, backoff, dead letter, requeue -----------------------------------------

  it("scenario 4, retry: a handler that always throws gets 3 attempts with backoff gaps, then the row is dead", async () => {
    const ref = nextRef();
    const outboxId = await enqueue(T_RETRY, ref);
    const { events } = startOutbox(
      T_RETRY,
      RETRY_POLICY,
      createOutboxOrderHandler(prisma, {
        beforeEffect: () => {
          throw new Error("always fails");
        },
      }),
    );

    const dead = await waitForRow(outboxId, "dead", (row) => row.state === "dead", 30_000);
    expect(dead).toMatchObject({ attempts: 3, lastError: "always fails" });
    expect(dead.finishedAt).not.toBeNull();

    const claims = events.filter((event) => event.kind === "claimed");
    expect(claims.map((event) => event.attempts)).toEqual([1, 2, 3]);

    // Each gap lies inside the window the documented backoff formula allows. The upper bound adds
    // the poll interval (0.5 s) and some slack for a busy machine.
    const gapsSeconds: number[] = [];
    for (let retry = 1; retry <= RETRY_POLICY.retryLimit; retry += 1) {
      const before = claims[retry - 1];
      const after = claims[retry];
      if (!before || !after) throw new Error("missing attempt");
      const gap = (after.at - before.at) / 1000;
      gapsSeconds.push(gap);
      const window = retryDelayWindow(RETRY_POLICY, retry);
      if (!window.ok) throw new Error(window.error.reason);
      expect(gap).toBeGreaterThanOrEqual(window.window.minSeconds - 0.1);
      expect(gap).toBeLessThanOrEqual(window.window.maxSeconds + 1.5);
    }
    console.info(
      `[2D] outbox backoff gaps (s): ${gapsSeconds.map((gap) => gap.toFixed(2)).join(", ")} (windows [1,2] and [2,4])`,
    );

    expect(await listOutboxByRef(prisma, ref)).toHaveLength(1); // the dead row is the only row
    expect(await countEffects(prisma, ref)).toBe(0);
  }, 60_000);

  it("scenario 4, retry: a handler that throws twice and then succeeds is not dead", async () => {
    const ref = nextRef();
    const outboxId = await enqueue(T_RETRY, ref);
    startOutbox(
      T_RETRY,
      RETRY_POLICY,
      createOutboxOrderHandler(prisma, {
        beforeEffect: (info) => {
          if (info.retryCount < 2) throw new Error("transient");
        },
      }),
    );
    const done = await waitForRow(outboxId, "done", (row) => row.state === "done", 30_000);
    expect(done).toMatchObject({ attempts: 3, lastError: null });
    expect(await countEffects(prisma, ref)).toBe(1);
  }, 60_000);

  it("scenario 4, requeue: a dead row is requeued, runs again from attempt 1, and applies its effect once", async () => {
    const ref = nextRef();
    let failing = true;
    const outboxId = await enqueue(T_REQUEUE, ref);
    startOutbox(
      T_REQUEUE,
      NO_RETRY_POLICY,
      createOutboxOrderHandler(prisma, {
        beforeEffect: () => {
          if (failing) throw new Error("forced failure");
        },
      }),
    );
    await waitForRow(outboxId, "dead", (row) => row.state === "dead");

    failing = false;
    expect(await requeueDead(prisma, { topic: T_REQUEUE, id: outboxId })).toEqual({ ok: true });
    const done = await waitForRow(outboxId, "done", (row) => row.state === "done");
    expect(done).toMatchObject({ attempts: 1, lastError: null });
    expect(await countEffects(prisma, ref)).toBe(1);
    expect(await listOutboxByRef(prisma, ref)).toHaveLength(1); // the same row, not a copy

    // Requeueing it again is refused: it is finished.
    expect(await requeueDead(prisma, { topic: T_REQUEUE, id: outboxId })).toEqual({
      ok: false,
      error: { kind: "wrong_state", state: "done" },
    });
  }, 60_000);

  it("scenario 4, requeue: refusals are typed and change nothing", async () => {
    const deadId = await makeDead(T_REQUEUE, nextRef());
    const pendingId = await enqueue(T_REQUEUE, nextRef());

    expect(await requeueDead(prisma, { topic: T_REQUEUE, id: "not-a-uuid" })).toEqual({
      ok: false,
      error: { kind: "invalid_id" },
    });
    expect(await requeueDead(prisma, { topic: "bad topic", id: deadId })).toMatchObject({
      ok: false,
      error: { kind: "invalid_topic" },
    });
    expect(await requeueDead(prisma, { topic: T_REQUEUE, id: randomUUID() })).toEqual({
      ok: false,
      error: { kind: "not_found" },
    });
    expect(await requeueDead(prisma, { topic: T_OTHER, id: deadId })).toEqual({
      ok: false,
      error: { kind: "wrong_topic", found: T_REQUEUE },
    });
    expect(await requeueDead(prisma, { topic: T_REQUEUE, id: pendingId })).toEqual({
      ok: false,
      error: { kind: "wrong_state", state: "pending" },
    });
    expect(await readOutboxRow(prisma, deadId)).toMatchObject({ state: "dead" }); // untouched
  });

  it("scenario 4, requeue: five requeues at the same moment, exactly one wins", async () => {
    const ref = nextRef();
    const deadId = await makeDead(T_REQUEUE, ref);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => requeueDead(prisma, { topic: T_REQUEUE, id: deadId })),
    );
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    for (const result of results.filter((candidate) => !candidate.ok)) {
      expect(result).toMatchObject({ ok: false, error: { kind: "wrong_state" } });
    }
    expect(await readOutboxRow(prisma, deadId)).toMatchObject({ state: "pending", attempts: 0 });

    startOutbox(T_REQUEUE, NO_RETRY_POLICY, createOutboxOrderHandler(prisma));
    await waitForRow(deadId, "done", (row) => row.state === "done");
    expect(await countEffects(prisma, ref)).toBe(1);
  }, 60_000);

  it("scenario 4, error text: only the message is kept, cut to the limit", async () => {
    const deadId = await makeDead(T_REQUEUE, nextRef(), new Error("x".repeat(2000)));
    const row = await readOutboxRow(prisma, deadId);
    expect(row?.lastError).toHaveLength(500);
    expect(row?.lastError?.endsWith("…")).toBe(true);
    expect(row?.lastError).not.toContain("    at ");
  });

  // ---- The fallback: outbox plus a pg-boss relay ------------------------------------------------

  async function startBossWorker(queue: string): Promise<AttemptInfo[]> {
    const attempts: AttemptInfo[] = [];
    const hooks: HandlerHooks = { onAttempt: (info) => attempts.push(info) };
    bossQueuesWorked.add(queue);
    await handle.boss.work<unknown>(
      queue,
      { pollingIntervalSeconds: 0.5, batchSize: 1 },
      createOrderHandler(prisma, hooks),
    );
    return attempts;
  }

  it("relay: a committed outbox row is handed to pg-boss, which runs it; the effect lands once", async () => {
    const ref = nextRef();
    const outboxId = await enqueue(T_RELAY, ref);
    await startBossWorker(Q_RELAY);
    startOutbox(
      T_RELAY,
      RETRY_POLICY,
      createBossRelayHandler(handle.boss, { targetQueue: Q_RELAY, dedupe: true }),
    );

    await waitForRow(outboxId, "done", (row) => row.state === "done");
    await waitFor("the pg-boss job to complete", async () =>
      (await listJobs(prisma, Q_RELAY, ref)).find((job) => job.state === "completed"),
    );
    expect(await countJobsByRef(prisma, Q_RELAY, ref)).toBe(1);
    expect(await countEffects(prisma, ref)).toBe(1);
  }, 60_000);

  /** Does what a relay does up to the crash: claim, send, and then vanish without marking done. */
  async function sendThenVanish(ref: string, dedupe: boolean): Promise<string> {
    const outboxId = await enqueue(T_RELAY, ref);
    const claimed = await claimBatch(prisma, T_RELAY, { leaseSeconds: 1, batchSize: 1 });
    const row = claimed.ok ? claimed.rows[0] : undefined;
    if (row?.id !== outboxId) throw new Error("expected to claim the new row");
    await createBossRelayHandler(handle.boss, { targetQueue: Q_RELAY, dedupe })(row);
    return outboxId; // no completeRow: this is the crash window
  }

  it("relay crash window, with dedupe: the second send is refused, so pg-boss holds one job", async () => {
    const ref = nextRef();
    const outboxId = await sendThenVanish(ref, true);
    await sleep(1200); // the lease runs out
    await startBossWorker(Q_RELAY);
    startOutbox(
      T_RELAY,
      RETRY_POLICY,
      createBossRelayHandler(handle.boss, { targetQueue: Q_RELAY, dedupe: true }),
    );

    const done = await waitForRow(outboxId, "done", (row) => row.state === "done");
    expect(done.attempts).toBe(2); // sent on attempt 1, "already sent" on attempt 2
    await waitFor("the pg-boss job to complete", async () =>
      (await listJobs(prisma, Q_RELAY, ref)).find((job) => job.state === "completed"),
    );
    expect(await countJobsByRef(prisma, Q_RELAY, ref)).toBe(1);
    expect(await countEffects(prisma, ref)).toBe(1);
  }, 60_000);

  it("relay crash window, without dedupe: pg-boss holds two jobs for one row, and the idempotent handler still applies the effect once", async () => {
    const ref = nextRef();
    const outboxId = await sendThenVanish(ref, false);
    await sleep(1200);
    const attempts = await startBossWorker(Q_RELAY);
    startOutbox(
      T_RELAY,
      RETRY_POLICY,
      createBossRelayHandler(handle.boss, { targetQueue: Q_RELAY, dedupe: false }),
    );

    await waitForRow(outboxId, "done", (row) => row.state === "done");
    await waitFor("both pg-boss jobs to complete", async () => {
      const jobs = await listJobs(prisma, Q_RELAY, ref);
      return jobs.length === 2 && jobs.every((job) => job.state === "completed") ? jobs : undefined;
    });
    expect(attempts).toHaveLength(2); // the work ran twice
    expect(await countEffects(prisma, ref)).toBe(1); // and still landed once
  }, 60_000);

  it("relay failure: a send to a queue that does not exist is retried by the outbox and then goes dead", async () => {
    const ref = nextRef();
    const outboxId = await enqueue(T_RELAY, ref);
    startOutbox(
      T_RELAY,
      NO_RETRY_POLICY,
      createBossRelayHandler(handle.boss, { targetQueue: "spike2d-no-such-queue", dedupe: true }),
    );
    const dead = await waitForRow(outboxId, "dead", (row) => row.state === "dead");
    expect(dead.lastError).toMatch(/spike2d-no-such-queue|queue/i);
    expect(await countJobsByRef(prisma, "spike2d-no-such-queue", ref)).toBe(0);
  }, 60_000);

  // ---- Measurements -----------------------------------------------------------------------------

  it("measurement, enqueue: the transaction that writes the order and queues the work, pg-boss and outbox interleaved", async () => {
    const warmup = 20;
    const samples = 300;
    const bossMs: number[] = [];
    const outboxMs: number[] = [];
    for (let i = 0; i < warmup + samples; i += 1) {
      const bossRef = `mb-${String(i)}-${nextRef()}`;
      const bossStart = performance.now();
      const bossResult = await createOrderWithJob(
        prisma,
        handle.boss,
        { ref: bossRef },
        { queue: Q_BENCH },
      );
      const bossTime = performance.now() - bossStart;

      const outboxRef = `mo-${String(i)}-${nextRef()}`;
      const outboxStart = performance.now();
      const outboxResult = await createOrderWithOutbox(
        prisma,
        { ref: outboxRef },
        { topic: OUTBOX_TOPIC },
      );
      const outboxTime = performance.now() - outboxStart;

      expect(bossResult.ok && outboxResult.ok).toBe(true);
      if (i >= warmup) {
        bossMs.push(bossTime);
        outboxMs.push(outboxTime);
      }
    }
    const boss = summariseTimings(bossMs);
    const outbox = summariseTimings(outboxMs);
    if (!boss.ok || !outbox.ok) throw new Error("no samples");
    console.info(`[2D] ${formatTimings("enqueue transaction, pg-boss", boss.summary)}`);
    console.info(`[2D] ${formatTimings("enqueue transaction, outbox ", outbox.summary)}`);
  }, 120_000);

  /** Polls for the effect every 5 ms and returns how long it took to appear. */
  async function msUntilEffect(ref: string): Promise<number> {
    const started = performance.now();
    await waitFor(
      `the effect of ${ref}`,
      async () => ((await countEffects(prisma, ref)) === 1 ? true : undefined),
      20_000,
      5,
    );
    return performance.now() - started;
  }

  it("measurement, latency: commit to effect with an idle worker polling every 0.5 s, pg-boss and outbox interleaved", async () => {
    await startBossWorker(Q_LATENCY);
    startOutbox(T_LATENCY, { ...RETRY_POLICY, retryLimit: 0 }, createOutboxOrderHandler(prisma));

    const rounds = 24;
    const bossMs: number[] = [];
    const outboxMs: number[] = [];
    for (let i = 0; i < rounds; i += 1) {
      await sleep(Math.floor(Math.random() * 500)); // a different phase of the poll cycle each time

      const bossRef = `lb-${nextRef()}`;
      const bossSent = await createOrderWithJob(
        prisma,
        handle.boss,
        { ref: bossRef },
        { queue: Q_LATENCY },
      );
      expect(bossSent.ok).toBe(true);
      bossMs.push(await msUntilEffect(bossRef));

      await sleep(Math.floor(Math.random() * 500));
      const outboxRef = `lo-${nextRef()}`;
      const outboxSent = await createOrderWithOutbox(
        prisma,
        { ref: outboxRef },
        { topic: T_LATENCY },
      );
      expect(outboxSent.ok).toBe(true);
      outboxMs.push(await msUntilEffect(outboxRef));
    }
    const boss = summariseTimings(bossMs);
    const outbox = summariseTimings(outboxMs);
    if (!boss.ok || !outbox.ok) throw new Error("no samples");
    console.info(`[2D] ${formatTimings("commit to effect, pg-boss", boss.summary)}`);
    console.info(`[2D] ${formatTimings("commit to effect, outbox ", outbox.summary)}`);
  }, 120_000);

  /** Counts finished work by polling the effect table, so both paths are timed the same way. */
  async function timeDrain(
    prefix: string,
    total: number,
    start: () => Promise<() => Promise<void>>,
  ) {
    const startedAt = performance.now();
    const stop = await start();
    await waitFor(
      `${String(total)} effects with prefix ${prefix}`,
      async () => ((await countEffectsWithPrefix(prisma, prefix)) >= total ? true : undefined),
      120_000,
      20,
    );
    const elapsedMs = performance.now() - startedAt;
    await stop();
    expect(await countEffectsWithPrefix(prisma, prefix)).toBe(total); // none twice, none missing
    return elapsedMs;
  }

  async function drainBoss(prefix: string, total: number, workersCount: number): Promise<number> {
    for (let from = 0; from < total; from += 500) {
      const chunk = Array.from({ length: Math.min(500, total - from) }, (_, i) => ({
        data: { ref: `${prefix}${String(from + i)}` },
      }));
      await handle.boss.insert(Q_DRAIN, chunk);
    }
    return timeDrain(prefix, total, async () => {
      bossQueuesWorked.add(Q_DRAIN);
      await handle.boss.work<unknown>(
        Q_DRAIN,
        {
          pollingIntervalSeconds: 0.5,
          batchSize: 10,
          localConcurrency: workersCount,
          burstWhenBatchFull: true,
        },
        createOrderHandler(prisma),
      );
      return async () => {
        await handle.boss.offWork(Q_DRAIN);
        bossQueuesWorked.delete(Q_DRAIN);
      };
    });
  }

  async function drainOutbox(prefix: string, total: number, workersCount: number): Promise<number> {
    await prisma.$executeRaw`
      INSERT INTO spike_outbox (topic, payload)
      SELECT ${T_DRAIN}, jsonb_build_object('ref', ${prefix} || g) FROM generate_series(0, ${total - 1}::int) AS g`;
    return timeDrain(prefix, total, () => {
      const started = Array.from({ length: workersCount }, () =>
        startOutbox(
          T_DRAIN,
          { ...RETRY_POLICY, retryLimit: 0, batchSize: 10 },
          createOutboxOrderHandler(prisma),
        ),
      );
      return Promise.resolve(async () => {
        await Promise.all(started.map(({ worker }) => worker.stop()));
      });
    });
  }

  it("measurement, drain: a backlog worked off by 1 worker and by 4 workers, batches of 10, pg-boss and outbox", async () => {
    const report = (label: string, total: number, elapsedMs: number): void => {
      console.info(
        `[2D] drain ${label}: ${String(total)} jobs in ${elapsedMs.toFixed(0)} ms = ` +
          `${throughputPerSecond(total, elapsedMs).toFixed(0)} jobs/s`,
      );
    };
    report("pg-boss, 1 worker ", 1000, await drainBoss("db1-", 1000, 1));
    await clearScenarioData(prisma, QUEUE_NAMES_2D);
    report("outbox,  1 worker ", 1000, await drainOutbox("do1-", 1000, 1));
    await clearScenarioData(prisma, QUEUE_NAMES_2D);
    await clearOutbox(prisma);
    report("pg-boss, 4 workers", 1000, await drainBoss("db4-", 1000, 4));
    await clearScenarioData(prisma, QUEUE_NAMES_2D);
    report("outbox,  4 workers", 1000, await drainOutbox("do4-", 1000, 4));

    const states = await prisma.$queryRaw<{ state: string; n: number }[]>`
      SELECT state, count(*)::int AS n FROM spike_outbox WHERE topic = ${T_DRAIN} GROUP BY state`;
    expect(states).toEqual([{ state: "done", n: 1000 }]);
  }, 240_000);
});
