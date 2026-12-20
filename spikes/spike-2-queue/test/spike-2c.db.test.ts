// Database tests for Spike 2C (T0b.11): worker modes, pools and privileges. They need
// SPIKE_2_DATABASE_URL (a superuser URL for the throwaway database recon_spike2, see docs/SETUP.md,
// "Spike 2"). The groups that run as the real runtime logins also need the three role URLs
// (SPIKE_2_OWNER_DATABASE_URL, SPIKE_2_API_DATABASE_URL, SPIKE_2_WORKER_DATABASE_URL) and skip
// themselves without them.
//
// A separate file from 2A/2B because it needs a different setup (privileged provisioning and
// three logins). It is safe next to spike-2.db.test.ts only because `test:db` passes
// --no-file-parallelism: every group here drops and rebuilds the pgboss schema.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fromPrisma } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countEffects, countOrders, countPartialWrites, jobState } from "../src/audit.js";
import {
  buildWebhookApp,
  fireBurst,
  startConnectionSampler,
  summariseBurst,
} from "../src/burst.js";
import { createSpikePrismaClient, type PrismaClient } from "../src/db.js";
import { createOrderWithJob } from "../src/enqueue.js";
import { describeSpikeDatabaseUrlError, parseSpikeDatabaseUrl } from "../src/env.js";
import {
  JOB_STATES,
  emptyStateCounts,
  readCachedQueueCounts,
  readDatabaseStateLabels,
  readStateCounts,
  type StateCounts,
} from "../src/job-stats.js";
import {
  PERMISSION_DENIED,
  PGBOSS_TABLE_GRANTS,
  bossObjectOwners,
  loginFacts,
  provisionPgBoss,
  trySql,
} from "../src/privileges.js";
import { spawnSpikeProc, type SpikeProc } from "../src/proc.js";
import {
  QUEUE_NAME,
  createBoss,
  createBossForMode,
  startBoss,
  type BossHandle,
  type QueueSpec,
} from "../src/queue.js";
import {
  ROLE_GROUPS,
  ROLE_LOGINS,
  describeRoleUrlsError,
  parseRoleUrls,
  type RoleUrls,
} from "../src/roles-env.js";
import {
  clearScenarioData,
  dropBossSchema,
  grantRuntimeAccess,
  prepareBusinessTable,
  prepareEffectTables,
} from "../src/setup.js";
import { createTransactionalHandler, readOpenTransactions } from "../src/transactional.js";

function readUrl(): string | undefined {
  const raw = process.env["SPIKE_2_DATABASE_URL"];
  if (raw === undefined || raw.trim() === "") return undefined;
  const parsed = parseSpikeDatabaseUrl(raw);
  if (!parsed.ok) throw new Error(describeSpikeDatabaseUrlError(parsed.error));
  return parsed.url;
}

function readRoles(): RoleUrls | undefined {
  const names = [
    "SPIKE_2_OWNER_DATABASE_URL",
    "SPIKE_2_API_DATABASE_URL",
    "SPIKE_2_WORKER_DATABASE_URL",
  ];
  if (names.every((name) => (process.env[name] ?? "").trim() === "")) return undefined;
  const parsed = parseRoleUrls(process.env);
  if (!parsed.ok) throw new Error(describeRoleUrlsError(parsed.error)); // half-set is a mistake
  return parsed.value;
}

const url = readUrl();
const roles = readRoles();
const spikeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(
  check: () => Promise<boolean>,
  timeoutMs: number,
  what: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(150);
  }
  throw new Error(`timed out after ${timeoutMs} ms waiting for: ${what}`);
}

let refCounter = 0;
const nextRef = (prefix: string): string => `${prefix}-${Date.now()}-${(refCounter += 1)}`;

// ---------------------------------------------------------------------------------------------
// Scenario 6: a transactional worker. Superuser; no roles needed.
// ---------------------------------------------------------------------------------------------
const TX_QUEUE = "spike2c-tx";
const TX_APP = "spike2c-tx-worker";

describe.skipIf(url === undefined)("Spike 2C scenario 6: the transactional worker", () => {
  let prisma: PrismaClient;
  let observer: PrismaClient;
  let installer: BossHandle;

  beforeAll(async () => {
    prisma = createSpikePrismaClient(url ?? "", 8);
    observer = createSpikePrismaClient(url ?? "", 2);
    await dropBossSchema(prisma);
    await prepareBusinessTable(prisma);
    await prepareEffectTables(prisma);
    installer = createBoss(url ?? "");
    await startBoss(installer.boss, [{ name: TX_QUEUE, options: { retryLimit: 0 } }]);
  }, 60_000);

  afterAll(async () => {
    await installer?.boss.stop({ graceful: false });
    await observer?.$disconnect();
    await prisma?.$disconnect();
  }, 30_000);

  interface Run {
    readonly ref: string;
    readonly finalState: string | null;
    /** Rows visible from OUTSIDE while the handler was holding its transaction open. */
    readonly during: { readonly partial: number; readonly effect: number } | null;
    readonly openSamples: number;
    readonly maxOpenSeconds: number;
    readonly workerErrors: readonly Error[];
  }

  async function runTransactionalJob(holdMs: number, fail: boolean): Promise<Run> {
    const ref = nextRef("tx");
    let writesMade = false;
    const worker = createBossForMode("worker", url ?? "", {
      poolSize: 4,
      applicationName: TX_APP,
      tuning: { superviseIntervalSeconds: 5, monitorIntervalSeconds: 5 },
    });
    await worker.boss.start();
    try {
      await worker.boss.work(
        TX_QUEUE,
        { transactional: true, pollingIntervalSeconds: 0.5, batchSize: 1 },
        createTransactionalHandler(prisma, {
          holdMs,
          failAfterWrites: fail,
          onWrites: () => {
            writesMade = true;
          },
        }),
      );
      const jobId = await installer.boss.send(TX_QUEUE, { ref });
      if (jobId === null) throw new Error("send returned no job id");

      let during: Run["during"] = null;
      let openSamples = 0;
      let maxOpenSeconds = 0;
      const deadline = Date.now() + holdMs + 20_000;
      let state: string | null = null;
      while (Date.now() < deadline) {
        state = await jobState(observer, TX_QUEUE, jobId);
        if (state === "completed" || state === "failed") break;
        if (writesMade && during === null) {
          during = {
            partial: await countPartialWrites(observer, ref),
            effect: await countEffects(observer, ref),
          };
        }
        const open = await readOpenTransactions(observer, TX_APP);
        if (open.length > 0) openSamples += 1;
        for (const transaction of open) {
          maxOpenSeconds = Math.max(maxOpenSeconds, transaction.ageSeconds);
        }
        await sleep(250);
      }
      return {
        ref,
        finalState: state,
        during,
        openSamples,
        maxOpenSeconds,
        workerErrors: worker.errors,
      };
    } finally {
      await worker.boss.stop({ graceful: true, timeout: 10_000 });
    }
  }

  it("success: the transactional write commits with the job, and is invisible until then", async () => {
    const run = await runTransactionalJob(1_500, false);
    expect(run.finalState).toBe("completed");
    // While the handler held its transaction: the Prisma write was already visible (own
    // connection, committed), the transactional one was not (uncommitted).
    expect(run.during).toEqual({ partial: 0, effect: 1 });
    // After the job completed both are there.
    expect(await countPartialWrites(observer, run.ref)).toBe(1);
    expect(await countEffects(observer, run.ref)).toBe(1);
    expect(run.workerErrors).toEqual([]);
  }, 40_000);

  it("failure: a Prisma write is NOT rolled back with the job, a transactional write is", async () => {
    const run = await runTransactionalJob(500, true);
    expect(run.finalState).toBe("failed");
    expect(await countEffects(observer, run.ref)).toBe(1); // committed on its own connection
    expect(await countPartialWrites(observer, run.ref)).toBe(0); // rolled back with the job
    expect(run.workerErrors).toEqual([]);
  }, 40_000);

  it("cost: the handler holds one connection in an open transaction for as long as it runs (1 s)", async () => {
    const run = await runTransactionalJob(1_000, false);
    expect(run.finalState).toBe("completed");
    expect(run.openSamples).toBeGreaterThanOrEqual(1);
    expect(run.maxOpenSeconds).toBeGreaterThanOrEqual(0.5);
  }, 40_000);

  it("cost: the same at 30 s. The transaction stays open the whole time and nothing times it out", async () => {
    const run = await runTransactionalJob(30_000, false);
    expect(run.finalState).toBe("completed");
    expect(run.maxOpenSeconds).toBeGreaterThanOrEqual(28);
    // Sampled every 250 ms for ~30 s: the transaction was open in nearly every sample.
    expect(run.openSamples).toBeGreaterThanOrEqual(100);
    expect(run.workerErrors).toEqual([]);
    console.info(
      `2C scenario 6: a 30 s handler kept a transaction open for up to ${run.maxOpenSeconds.toFixed(1)} s ` +
        `(${run.openSamples} samples)`,
    );
  }, 90_000);
});

// ---------------------------------------------------------------------------------------------
// Scenario 7, first half: send-only mode, privileges and the provisioning plan. Real logins.
// ---------------------------------------------------------------------------------------------
const STATS_QUEUE = "spike2c-stats";
const STATS_DLQ = "spike2c-stats-dlq";
const PRIVILEGE_QUEUES: readonly QueueSpec[] = [
  { name: QUEUE_NAME },
  { name: STATS_DLQ },
  {
    name: STATS_QUEUE,
    options: { retryLimit: 1, retryDelay: 1, deadLetter: STATS_DLQ },
  },
];

async function provisionEverything(
  superuser: PrismaClient,
  roleUrls: RoleUrls,
  queues: readonly QueueSpec[],
): Promise<readonly Error[]> {
  await prepareBusinessTable(superuser);
  await prepareEffectTables(superuser);
  await grantRuntimeAccess(superuser);
  // pg-boss must not need pgcrypto: take it away before the install.
  await superuser.$executeRawUnsafe("DROP EXTENSION IF EXISTS pgcrypto CASCADE");
  const result = await provisionPgBoss({ superuser, ownerUrl: roleUrls.owner, queues });
  return result.errors;
}

describe.skipIf(url === undefined || roles === undefined)(
  "Spike 2C scenario 7: privileges, send-only mode and the stats source",
  () => {
    const roleUrls = roles as RoleUrls;
    let superuser: PrismaClient;
    let apiPrisma: PrismaClient;
    let workerPrisma: PrismaClient;
    let api: BossHandle;
    let provisionErrors: readonly Error[] = [];

    beforeAll(async () => {
      superuser = createSpikePrismaClient(url ?? "", 4);
      provisionErrors = await provisionEverything(superuser, roleUrls, PRIVILEGE_QUEUES);
      apiPrisma = createSpikePrismaClient(roleUrls.api, 5, "spike2-api-prisma");
      workerPrisma = createSpikePrismaClient(roleUrls.worker, 3, "spike2-worker-prisma");
      api = createBossForMode("send_only", roleUrls.api, {
        poolSize: 2,
        applicationName: "spike2-api-boss",
      });
      await api.boss.start();
    }, 60_000);

    afterAll(async () => {
      await api?.boss.stop({ graceful: false });
      await apiPrisma?.$disconnect();
      await workerPrisma?.$disconnect();
      await superuser?.$disconnect();
    }, 30_000);

    it("the owner installs pg-boss with no CREATE on the database and no pgcrypto", async () => {
      expect(provisionErrors).toEqual([]);
      const owner = await loginFacts(superuser, ROLE_LOGINS.owner);
      expect(owner.canCreateInDatabase).toBe(false);
      const extensions = await superuser.$queryRaw<{ name: string }[]>`
        SELECT extname::text AS name FROM pg_extension WHERE extname = 'pgcrypto'`;
      expect(extensions).toEqual([]);
      const versions = await superuser.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pgboss.version`;
      expect(versions[0]?.n).toBe(1);
    });

    it("every pg-boss table and function belongs to recon_owner, not to a login", async () => {
      expect(await bossObjectOwners(superuser)).toEqual([ROLE_GROUPS.owner]);
    });

    it("the runtime logins can see the schema but may create nothing anywhere", async () => {
      for (const login of [ROLE_LOGINS.api, ROLE_LOGINS.worker]) {
        const facts = await loginFacts(superuser, login);
        expect(facts).toEqual({
          canUseBossSchema: true,
          canCreateInBossSchema: false,
          canCreateInPublic: false,
          canCreateInDatabase: false,
        });
      }
      for (const client of [apiPrisma, workerPrisma]) {
        for (const statement of [
          "CREATE TABLE pgboss.rogue (x int)",
          "CREATE TABLE public.rogue (x int)",
          "DROP TABLE pgboss.job_common",
          "ALTER TABLE pgboss.queue ADD COLUMN rogue int",
          "TRUNCATE pgboss.job",
        ]) {
          expect(await trySql(client, statement)).toEqual({
            ok: false,
            sqlState: PERMISSION_DENIED,
          });
        }
      }
    });

    it("the grants are exactly the list in privileges.ts: nothing extra on any pgboss table", async () => {
      const privileges = ["SELECT", "INSERT", "UPDATE", "DELETE"] as const;
      const tables = await superuser.$queryRaw<{ name: string }[]>`
        SELECT c.relname::text AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'pgboss' AND c.relkind IN ('r', 'p') ORDER BY 1`;
      const actual: string[] = [];
      for (const table of tables) {
        for (const role of ["recon_api", "recon_worker"] as const) {
          for (const privilege of privileges) {
            const rows = await superuser.$queryRawUnsafe<{ ok: boolean }[]>(
              `SELECT has_table_privilege('${role}', 'pgboss.${table.name}', '${privilege}') AS ok`,
            );
            if (rows[0]?.ok === true) actual.push(`${role}:${table.name}:${privilege}`);
          }
        }
      }
      const expected = PGBOSS_TABLE_GRANTS.flatMap((grant) =>
        grant.tables.flatMap((table) =>
          grant.privileges.map((privilege) => `${grant.role}:${table}:${privilege}`),
        ),
      );
      expect(actual.sort()).toEqual(expected.sort());
    });

    it("send-only start() raises no error event", () => {
      expect(api.errors).toEqual([]);
    });

    it("send-only: start() is still required, even for a send that joins a Prisma transaction", async () => {
      const unstarted = createBossForMode("send_only", roleUrls.api, {
        poolSize: 1,
        applicationName: "spike2c-unstarted",
      });
      await expect(unstarted.boss.send(QUEUE_NAME, { ref: nextRef("unstarted") })).rejects.toThrow(
        /start\(\)/,
      );
      await expect(
        apiPrisma.$transaction(async (tx) =>
          unstarted.boss.send(QUEUE_NAME, { ref: nextRef("unstarted-tx") }, { db: fromPrisma(tx) }),
        ),
      ).rejects.toThrow(/start\(\)/);
    });

    it("send-only: the API commits an order and its job together, as recon_api_login", async () => {
      const ref = nextRef("api");
      const result = await createOrderWithJob(apiPrisma, api.boss, { ref });
      expect(result.ok).toBe(true);
      expect(await countOrders(superuser, ref)).toBe(1);
      if (result.ok) expect(await jobState(superuser, QUEUE_NAME, result.jobId)).toBe("created");
    });

    it("send-only: a plain send on pg-boss's own connection works too", async () => {
      const jobId = await api.boss.send(QUEUE_NAME, { ref: nextRef("plain") });
      expect(jobId).not.toBeNull();
      expect(api.errors).toEqual([]);
    });

    it("send-only: the API cannot create a queue, change a job or delete one", async () => {
      await expect(api.boss.createQueue("spike2c-rogue")).rejects.toThrow(/permission denied/);
      for (const statement of [
        "UPDATE pgboss.job SET state = 'failed'",
        "DELETE FROM pgboss.job",
        "UPDATE pgboss.queue SET policy = 'short'",
        "DELETE FROM pgboss.queue",
      ]) {
        expect(await trySql(apiPrisma, statement)).toEqual({
          ok: false,
          sqlState: PERMISSION_DENIED,
        });
      }
    });

    it("the worker role runs jobs and supervises with no error: success, retry and dead letter", async () => {
      const worker = createBossForMode("worker", roleUrls.worker, {
        poolSize: 4,
        applicationName: "spike2-worker-boss",
        tuning: { superviseIntervalSeconds: 1, monitorIntervalSeconds: 1 },
      });
      await worker.boss.start();
      try {
        await worker.boss.work(
          STATS_QUEUE,
          { pollingIntervalSeconds: 0.5, batchSize: 1 },
          async (jobs) => {
            for (const job of jobs) {
              const data = job.data as { fail?: boolean };
              if (data.fail === true) throw new Error("fails on purpose");
            }
          },
        );
        await api.boss.send(STATS_QUEUE, { ok: true });
        await api.boss.send(STATS_QUEUE, { fail: true });
        // The failing job: attempt, retry after 1 s, second attempt, then a copy in the dead-letter queue.
        await waitFor(
          async () => {
            const main = await readStateCounts(apiPrisma, STATS_QUEUE);
            const dead = await readStateCounts(apiPrisma, STATS_DLQ);
            return (
              main.ok &&
              dead.ok &&
              main.counts.completed === 1 &&
              main.counts.failed === 1 &&
              dead.counts.created === 1
            );
          },
          30_000,
          "one completed, one failed, one dead-lettered",
        );
        expect(worker.errors).toEqual([]);
        // Wait for at least one more supervision pass: the worker must stay clean through it.
        await sleep(2_500);
        expect(worker.errors).toEqual([]);
      } finally {
        await worker.boss.stop({ graceful: true, timeout: 10_000 });
      }
    }, 60_000);

    it("job states: the six names in the code are the six the database defines", async () => {
      const labels = await readDatabaseStateLabels(superuser);
      expect([...labels].sort()).toEqual([...JOB_STATES].sort());
    });

    it("stats: the API role reads exact counts by state with the SELECT it already has", async () => {
      const asApi = await readStateCounts(apiPrisma, STATS_QUEUE);
      const asSuperuser = await readStateCounts(superuser, STATS_QUEUE);
      expect(asApi).toEqual(asSuperuser);
      const expected: StateCounts = { ...emptyStateCounts(), completed: 1, failed: 1 };
      expect(asApi.ok && asApi.counts).toEqual(expected);
      // A dead-lettered job is a `created` job in the dead-letter queue, not a state of its own.
      const dead = await readStateCounts(apiPrisma, STATS_DLQ);
      expect(dead.ok && dead.counts).toEqual({ ...emptyStateCounts(), created: 1 });
    });

    it("stats: the counts are exact at once, not as stale as a cache", async () => {
      const before = await readStateCounts(apiPrisma, QUEUE_NAME);
      await api.boss.send(QUEUE_NAME, { ref: nextRef("fresh") });
      const after = await readStateCounts(apiPrisma, QUEUE_NAME);
      if (!before.ok || !after.ok) throw new Error("expected counts");
      expect(after.counts.created).toBe(before.counts.created + 1);
      // Informational: what the cached counts on the queue row say right now.
      const cached = await readCachedQueueCounts(apiPrisma, QUEUE_NAME);
      console.info(
        `2C stats: exact created=${after.counts.created}, cached on the queue row: ${JSON.stringify(cached)}`,
      );
    });

    it("stats: boss.getQueueStats() works for the API role only while the cache is fresh", async () => {
      // Fresh: the cache was refreshed a moment ago, so the call only reads.
      await superuser.$executeRaw`UPDATE pgboss.queue SET monitor_on = now() WHERE name = ${STATS_QUEUE}`;
      const fresh = await api.boss.getQueueStats(STATS_QUEUE);
      expect(fresh[0]?.name).toBe(STATS_QUEUE);

      // Stale: pg-boss re-counts the whole job table and WRITES the result to pgboss.queue, which
      // the API role may not do. The same call now fails: an intermittent failure that depends on
      // when a worker last refreshed the cache, and a count taken on the request path. Not usable.
      await superuser.$executeRaw`
        UPDATE pgboss.queue SET monitor_on = now() - interval '1 hour' WHERE name = ${STATS_QUEUE}`;
      await expect(api.boss.getQueueStats(STATS_QUEUE)).rejects.toThrow(/permission denied/);
    });

    it("stats: the worker role (which may UPDATE the queue row) can call getQueueStats even when stale", async () => {
      await superuser.$executeRaw`
        UPDATE pgboss.queue SET monitor_on = now() - interval '1 hour' WHERE name = ${STATS_QUEUE}`;
      const worker = createBossForMode("worker", roleUrls.worker, {
        poolSize: 2,
        applicationName: "spike2-worker-stats",
      });
      await worker.boss.start();
      try {
        const stats = await worker.boss.getQueueStats(STATS_QUEUE);
        expect(stats.length).toBeGreaterThanOrEqual(1);
        expect(stats[0]?.name).toBe(STATS_QUEUE);
        expect(worker.errors).toEqual([]);
      } finally {
        await worker.boss.stop({ graceful: false });
      }
    });
  },
);

// ---------------------------------------------------------------------------------------------
// Scenario 7, second half: the 200-request burst and the two pools.
// ---------------------------------------------------------------------------------------------
describe.skipIf(url === undefined || roles === undefined)(
  "Spike 2C scenario 7: 200 simultaneous webhook-shaped requests",
  () => {
    const roleUrls = roles as RoleUrls;
    let superuser: PrismaClient;
    let observer: PrismaClient;

    beforeAll(async () => {
      superuser = createSpikePrismaClient(url ?? "", 3);
      observer = createSpikePrismaClient(url ?? "", 2);
      await provisionEverything(superuser, roleUrls, [{ name: QUEUE_NAME }]);
    }, 60_000);

    afterAll(async () => {
      await observer?.$disconnect();
      await superuser?.$disconnect();
    }, 30_000);

    async function countJobs(): Promise<number> {
      const rows = await superuser.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pgboss.job WHERE name = ${QUEUE_NAME}`;
      return rows[0]?.n ?? 0;
    }
    async function countAllOrders(): Promise<number> {
      const rows = await superuser.$queryRaw<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM spike_order`;
      return rows[0]?.n ?? 0;
    }

    async function withApp<T>(
      prismaPool: number,
      holdMs: number | undefined,
      label: string,
      body: (baseUrl: string, errors: readonly Error[]) => Promise<T>,
    ): Promise<T> {
      const prisma = createSpikePrismaClient(roleUrls.api, prismaPool, `${label}-prisma`);
      const handle = createBossForMode("send_only", roleUrls.api, {
        poolSize: 2,
        applicationName: `${label}-boss`,
      });
      await handle.boss.start();
      const app = buildWebhookApp({
        prisma,
        boss: handle.boss,
        queue: QUEUE_NAME,
        ...(holdMs === undefined ? {} : { holdMs }),
      });
      await app.listen({ host: "127.0.0.1", port: 0 });
      const address = app.server.address();
      if (address === null || typeof address === "string") throw new Error("no TCP address");
      try {
        return await body(`http://127.0.0.1:${address.port}`, handle.errors);
      } finally {
        await app.close();
        await handle.boss.stop({ graceful: true });
        await prisma.$disconnect();
      }
    }

    it("a Prisma pool of 5 and a pg-boss pool of 2 serve 200 simultaneous requests, all accepted", async () => {
      await clearScenarioData(superuser, [QUEUE_NAME]);
      const names = ["spike2c-burst-prisma", "spike2c-burst-boss"] as const;
      const { summary, peak, samples, errors } = await withApp(
        5,
        undefined,
        "spike2c-burst",
        async (baseUrl, bossErrors) => {
          const sampler = startConnectionSampler(observer, names);
          const outcomes = await fireBurst(baseUrl, 200, nextRef("burst"));
          const measured = await sampler.stop();
          return {
            summary: summariseBurst(outcomes),
            peak: measured.peak,
            samples: measured.samples,
            errors: bossErrors,
          };
        },
      );
      expect(summary.total).toBe(200);
      expect(summary.accepted).toBe(200);
      expect(summary.clientErrors + summary.serverErrors + summary.networkErrors).toBe(0);
      // Every accepted request left exactly one order and one job: nothing lost, nothing doubled.
      expect(await countAllOrders()).toBe(200);
      expect(await countJobs()).toBe(200);
      // The pools stayed inside their budget: 200 requests did not become 200 connections.
      expect(peak["spike2c-burst-prisma"]).toBeLessThanOrEqual(5);
      expect(peak["spike2c-burst-boss"]).toBeLessThanOrEqual(2);
      expect(errors).toEqual([]);
      console.info(
        `2C burst: 200/200 accepted, p50 ${summary.p50Ms.toFixed(0)} ms, p95 ${summary.p95Ms.toFixed(0)} ms, ` +
          `max ${summary.maxMs.toFixed(0)} ms; peak connections prisma=${peak["spike2c-burst-prisma"]}, ` +
          `boss=${peak["spike2c-burst-boss"]} (${samples} samples)`,
      );
    }, 90_000);

    it("a replayed ref during the burst is a 200, not an error", async () => {
      await clearScenarioData(superuser, [QUEUE_NAME]);
      await withApp(5, undefined, "spike2c-replay", async (baseUrl) => {
        const ref = nextRef("replay");
        const first = await fetch(`${baseUrl}/spike/webhook`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ref }),
        });
        const second = await fetch(`${baseUrl}/spike/webhook`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ref }),
        });
        expect([first.status, second.status]).toEqual([202, 200]);
        const bad = await fetch(`${baseUrl}/spike/webhook`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ref: "no spaces allowed" }),
        });
        expect(bad.status).toBe(400);
      });
      expect(await countAllOrders()).toBe(1);
      expect(await countJobs()).toBe(1);
    }, 30_000);

    it("NEGATIVE CONTROL: a Prisma pool of 1 with slow transactions fails visibly, and still never loses atomicity", async () => {
      await clearScenarioData(superuser, [QUEUE_NAME]);
      const summary = await withApp(1, 40, "spike2c-starved", async (baseUrl) => {
        const outcomes = await fireBurst(baseUrl, 200, nextRef("starved"));
        // Still alive afterwards: a normal request is served.
        const after = await fetch(`${baseUrl}/spike/webhook`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ref: nextRef("after-starved") }),
        });
        expect(after.status).toBe(202);
        return summariseBurst(outcomes);
      });
      // Every request got an answer (no hang, no dropped socket) ...
      expect(summary.total).toBe(200);
      expect(summary.networkErrors).toBe(0);
      // ... exhaustion shows up as a clean 503 for those that waited too long ...
      expect(summary.serverErrors).toBeGreaterThan(0);
      expect(summary.accepted + summary.serverErrors).toBe(200);
      // ... and the orders and jobs still match one to one: a failed request left neither.
      const orders = await countAllOrders();
      const jobs = await countJobs();
      expect(orders).toBe(jobs);
      expect(orders).toBe(summary.accepted + 1); // + the request sent afterwards
      console.info(
        `2C starved pool: ${summary.accepted} accepted, ${summary.serverErrors} refused with 503 (pool 1, 40 ms hold)`,
      );
    }, 90_000);
  },
);

// ---------------------------------------------------------------------------------------------
// Scenario 9: the API and the worker as two operating-system processes.
// ---------------------------------------------------------------------------------------------
describe.skipIf(url === undefined || roles === undefined)(
  "Spike 2C scenario 9: separate API and worker processes",
  () => {
    const roleUrls = roles as RoleUrls;
    let superuser: PrismaClient;
    const started: SpikeProc[] = [];

    beforeAll(async () => {
      superuser = createSpikePrismaClient(url ?? "", 3);
      await provisionEverything(superuser, roleUrls, [{ name: QUEUE_NAME }]);
    }, 60_000);

    afterAll(async () => {
      for (const proc of started) await proc.kill();
      await superuser?.$disconnect();
    }, 30_000);

    const start = (
      entry: "api-process" | "worker-process",
      databaseUrl: string,
      pools: string,
    ): SpikeProc => {
      const proc = spawnSpikeProc({ spikeRoot, entry, databaseUrl, queue: QUEUE_NAME, pools });
      started.push(proc);
      return proc;
    };

    async function post(port: number, ref: string): Promise<number> {
      const response = await fetch(`http://127.0.0.1:${port}/spike/webhook`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ref }),
      });
      await response.arrayBuffer();
      return response.status;
    }
    async function effects(): Promise<number> {
      const rows = await superuser.$queryRaw<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM spike_effect`;
      return rows[0]?.n ?? 0;
    }
    async function states(): Promise<StateCounts> {
      const result = await readStateCounts(superuser, QUEUE_NAME);
      if (!result.ok) throw new Error("unknown job state");
      return result.counts;
    }
    async function loginsOf(applicationName: string): Promise<string[]> {
      const rows = await superuser.$queryRaw<{ login: string }[]>`
        SELECT DISTINCT usename::text AS login FROM pg_stat_activity
        WHERE datname = current_database() AND application_name = ${applicationName}`;
      return rows.map((row) => row.login);
    }

    it("the API keeps accepting while the worker is down, and the worker drains once it is back, even with the API gone", async () => {
      await clearScenarioData(superuser, [QUEUE_NAME]);

      // 1. Both processes start, each logged in as its own role.
      const api = start("api-process", roleUrls.api, "5,2");
      const worker = start("worker-process", roleUrls.worker, "3,3");
      const { port } = await api.waitForEvent("listening", 40_000);
      await worker.waitForEvent("ready", 40_000);

      // 2. They cooperate through the database alone: 5 webhooks in, 5 effects out.
      for (let i = 0; i < 5; i += 1) expect(await post(port, `p9-a-${i}`)).toBe(202);
      await waitFor(async () => (await effects()) === 5, 20_000, "5 effects from the first worker");

      // Each process really is its role: Prisma opens connections lazily, so look now, not at start.
      expect(await loginsOf("spike2-api-prisma")).toEqual([ROLE_LOGINS.api]);
      expect(await loginsOf("spike2-api-boss")).toEqual([ROLE_LOGINS.api]);
      expect(await loginsOf("spike2-worker-prisma")).toEqual([ROLE_LOGINS.worker]);
      expect(await loginsOf("spike2-worker-boss")).toEqual([ROLE_LOGINS.worker]);

      // 3. The worker is stopped cleanly.
      const workerExit = await worker.stop(20_000);
      expect(workerExit).toEqual({ code: 0, signal: null });
      expect(worker.events().some((event) => event.event === "stopped")).toBe(true);

      // 4. With no worker running, the API still answers 202 and the jobs wait in `created`.
      for (let i = 0; i < 10; i += 1) expect(await post(port, `p9-b-${i}`)).toBe(202);
      const waiting = await states();
      expect(waiting.created).toBe(10);
      expect(waiting.completed).toBe(5);
      expect(await effects()).toBe(5);

      // 5. The API goes away too. Nobody is accepting now; the 10 jobs are still waiting.
      const apiExit = await api.stop(20_000);
      expect(apiExit).toEqual({ code: 0, signal: null });
      await expect(post(port, "p9-late")).rejects.toThrow();
      expect((await states()).created).toBe(10);

      // 6. A new worker starts with no API process alive and drains everything.
      const worker2 = start("worker-process", roleUrls.worker, "3,3");
      await worker2.waitForEvent("ready", 40_000);
      await waitFor(async () => (await effects()) === 15, 30_000, "15 effects after the restart");
      const finalStates = await states();
      expect(finalStates.completed).toBe(15);
      expect(
        finalStates.created + finalStates.active + finalStates.retry + finalStates.failed,
      ).toBe(0);
      expect((await worker2.stop(20_000)).code).toBe(0);

      // 7. Under real logins, none of the three processes reported an error.
      for (const proc of [api, worker, worker2]) {
        expect(proc.events().filter((event) => event.event === "error")).toEqual([]);
      }
    }, 150_000);
  },
);
