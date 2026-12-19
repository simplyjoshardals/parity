// Database tests for Spike 2, part 2A (T0b.9): atomic enqueue with pg-boss and Prisma. They need
// SPIKE_2_DATABASE_URL (a throwaway database named recon_spike2, see docs/SETUP.md, "Spike 2") and
// skip themselves without it. One file, because every run drops and rebuilds the pgboss schema and
// the spike_order table (`test:db` also passes --no-file-parallelism).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { countJobsById, countJobsByRef, countOrders, jobState } from "../src/audit.js";
import { createSpikePrismaClient, type PrismaClient } from "../src/db.js";
import { createOrderWithJob, createOrderWithUnenlistedJob } from "../src/enqueue.js";
import { describeSpikeDatabaseUrlError, parseSpikeDatabaseUrl } from "../src/env.js";
import { QUEUE_NAME, createBoss, startBoss, type BossHandle } from "../src/queue.js";
import { clearData, dropBossSchema, prepareBusinessTable } from "../src/setup.js";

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
