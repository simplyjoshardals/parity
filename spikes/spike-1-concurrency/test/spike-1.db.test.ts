// Database tests for Spike 1 (T0b.7). They need SPIKE_1_DATABASE_URL (a throwaway database named
// recon_spike1, see docs/SETUP.md, "Spike 1") and skip themselves without it. Everything is in ONE
// file because every test rebuilds the same three tables: two files in parallel would drop each
// other's tables (`test:db` also passes --no-file-parallelism, as the spike-3 tests do).
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { auditRound } from "../src/audit.js";
import { createSpikePrismaClient, type PrismaClient } from "../src/db.js";
import { describeSpikeDatabaseUrlError, parseSpikeDatabaseUrl } from "../src/env.js";
import { classifyAttemptError } from "../src/errors.js";
import { INDEX_NAME, loadRecordIds, prepareDatabase, resetMatches } from "../src/setup.js";
import { runAttempt } from "../src/attempt.js";
import { forUpdateOrdered } from "../src/strategies/for-update-ordered.js";
import type { Strategy } from "../src/strategies/types.js";
import type { AttemptOutcome } from "../src/types.js";

const run = promisify(execFile);
const LEG = "internal_to_provider" as const;
const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));

function readUrl(): string | undefined {
  const raw = process.env["SPIKE_1_DATABASE_URL"];
  if (raw === undefined || raw.trim() === "") return undefined; // the tests skip themselves
  const parsed = parseSpikeDatabaseUrl(raw);
  if (!parsed.ok) throw new Error(describeSpikeDatabaseUrlError(parsed.error));
  return parsed.url;
}

const url = readUrl();

describe.skipIf(url === undefined)("Spike 1 against a real database", () => {
  let prisma: PrismaClient;
  let ids: string[] = [];

  const attempt = (strategy: Strategy, recordIds: readonly string[]): Promise<AttemptOutcome> =>
    runAttempt(prisma, strategy, { recordIds, leg: LEG });

  const indexExists = async (): Promise<boolean> => {
    const rows = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_indexes WHERE indexname = ${INDEX_NAME}`;
    return rows[0]?.n === 1;
  };

  beforeAll(() => {
    // 16 connections: the concurrency tests run up to 12 attempts at once in this one process.
    prisma = createSpikePrismaClient(url ?? "", 16);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prepareDatabase(prisma, { pool: 20, indexOn: true });
    ids = await loadRecordIds(prisma);
  });

  describe("the database", () => {
    it("is built with the three tables, the seeded records and the unique index", async () => {
      expect(ids).toHaveLength(20);
      expect(await indexExists()).toBe(true);
    });

    it("drops the index when asked, and resetMatches keeps the records", async () => {
      await prepareDatabase(prisma, { pool: 5, indexOn: false });
      expect(await indexExists()).toBe(false);
      expect(await loadRecordIds(prisma)).toHaveLength(5);

      await prepareDatabase(prisma, { pool: 5, indexOn: true });
      await attempt(forUpdateOrdered, (await loadRecordIds(prisma)).slice(0, 2));
      expect((await auditRound(prisma)).matches).toBe(1);
      await resetMatches(prisma);
      expect((await auditRound(prisma)).matches).toBe(0);
      expect(await loadRecordIds(prisma)).toHaveLength(5);
    });
  });

  describe("strategy 1 (for-update-ordered), one attempt at a time", () => {
    it("matches a set of free records and writes one match with one active item per record", async () => {
      const outcome = await attempt(forUpdateOrdered, ids.slice(0, 3));
      expect(outcome.status).toBe("matched");
      expect(await auditRound(prisma)).toEqual({
        doubleMatched: 0,
        matches: 1,
        activeItems: 3,
        emptyMatches: 0,
      });
    });

    it("allocates each record's whole amount", async () => {
      await attempt(forUpdateOrdered, ids.slice(0, 1));
      const rows = await prisma.$queryRaw<{ ok: boolean }[]>`
        SELECT bool_and(i.allocated_minor = r.amount_minor) AS ok
        FROM spike_match_item i JOIN spike_record r ON r.id = i.source_record_id`;
      expect(rows[0]?.ok).toBe(true);
    });

    it("rejects a second match that shares even one record, and writes nothing", async () => {
      await attempt(forUpdateOrdered, ids.slice(0, 2));
      const outcome = await attempt(forUpdateOrdered, [ids[1] ?? "", ids[5] ?? ""]);
      expect(outcome).toEqual({ status: "rejected", reason: "already_matched" });
      const audit = await auditRound(prisma);
      expect(audit.matches).toBe(1);
      expect(audit.activeItems).toBe(2);
    });

    it("allows a disjoint match", async () => {
      await attempt(forUpdateOrdered, ids.slice(0, 2));
      expect((await attempt(forUpdateOrdered, ids.slice(2, 4))).status).toBe("matched");
    });

    it("rejects a record that does not exist, even when the others are free", async () => {
      const missing = "00000000-0000-4000-8000-000000000000";
      const outcome = await attempt(forUpdateOrdered, [ids[0] ?? "", missing]);
      expect(outcome).toEqual({ status: "rejected", reason: "record_not_found" });
      expect((await auditRound(prisma)).matches).toBe(0);
    });

    it("treats the same id listed twice as one record", async () => {
      const id = ids[0] ?? "";
      expect((await attempt(forUpdateOrdered, [id, id])).status).toBe("matched");
      expect((await auditRound(prisma)).activeItems).toBe(1);
    });
  });

  describe("strategy 1, concurrent attempts on the SAME records", () => {
    const contenders = 12;

    async function race(strategy: Strategy): Promise<AttemptOutcome[]> {
      const same = ids.slice(0, 3);
      return Promise.all(Array.from({ length: contenders }, () => attempt(strategy, same)));
    }

    it("lets exactly one win and rejects the rest as already matched (index on)", async () => {
      const outcomes = await race(forUpdateOrdered);
      expect(outcomes.filter((o) => o.status === "matched")).toHaveLength(1);
      expect(outcomes.filter((o) => o.status === "rejected")).toHaveLength(contenders - 1);
      const audit = await auditRound(prisma);
      expect(audit).toMatchObject({ doubleMatched: 0, matches: 1, activeItems: 3 });
    });

    it("lets exactly one win with the unique index DROPPED: the locking alone is enough", async () => {
      await prepareDatabase(prisma, { pool: 20, indexOn: false });
      ids = await loadRecordIds(prisma);
      expect(await indexExists()).toBe(false);
      const outcomes = await race(forUpdateOrdered);
      expect(outcomes.filter((o) => o.status === "matched")).toHaveLength(1);
      expect(await auditRound(prisma)).toMatchObject({ doubleMatched: 0, matches: 1 });
    });

    it("never deadlocks when the same records are requested in opposite orders", async () => {
      const [a, b] = [ids.slice(0, 4), ids.slice(0, 4).reverse()];
      const outcomes = await Promise.all(
        Array.from({ length: 10 }, (_, index) =>
          attempt(forUpdateOrdered, index % 2 === 0 ? a : b),
        ),
      );
      expect(outcomes.filter((o) => o.status === "matched")).toHaveLength(1);
    });
  });

  describe("the auditor", () => {
    it("sees a record in two active matches when the index is not there to stop it", async () => {
      await prepareDatabase(prisma, { pool: 5, indexOn: false });
      const [record] = await loadRecordIds(prisma);
      for (let i = 0; i < 2; i += 1) {
        await prisma.$executeRaw`
          WITH m AS (INSERT INTO spike_match (leg) VALUES (${LEG}) RETURNING id)
          INSERT INTO spike_match_item (match_id, leg, source_record_id, allocated_minor)
          SELECT m.id, ${LEG}, ${record}::uuid, 100 FROM m`;
      }
      expect(await auditRound(prisma)).toMatchObject({
        doubleMatched: 1,
        matches: 2,
        activeItems: 2,
      });
    });

    it("sees a match with no items", async () => {
      await prisma.$executeRaw`INSERT INTO spike_match (leg) VALUES (${LEG})`;
      expect(await auditRound(prisma)).toMatchObject({ matches: 1, emptyMatches: 1 });
    });

    it("does not call the same record in two different legs a double match", async () => {
      await prepareDatabase(prisma, { pool: 5, indexOn: true });
      const [record] = await loadRecordIds(prisma);
      for (const leg of ["internal_to_provider", "payments_to_settlement"]) {
        await prisma.$executeRaw`
          WITH m AS (INSERT INTO spike_match (leg) VALUES (${leg}) RETURNING id)
          INSERT INTO spike_match_item (match_id, leg, source_record_id, allocated_minor)
          SELECT m.id, ${leg}, ${record}::uuid, 100 FROM m`;
      }
      expect(await auditRound(prisma)).toMatchObject({ doubleMatched: 0, matches: 2 });
    });
  });

  describe("real errors, as Prisma 7.10.1 reports them", () => {
    // The same collision reached two ways, because Prisma reports a failed raw query (P2010 with the
    // Postgres code inside) differently from a failed model query (P2002).
    async function firstMatchOf(record: string): Promise<void> {
      await prisma.$executeRaw`
        WITH m AS (INSERT INTO spike_match (leg) VALUES (${LEG}) RETURNING id)
        INSERT INTO spike_match_item (match_id, leg, source_record_id, allocated_minor)
        SELECT m.id, ${LEG}, ${record}::uuid, 100 FROM m`;
    }

    it("classifies the unique index firing on a raw insert as unique_violation", async () => {
      const record = ids[0] ?? "";
      await firstMatchOf(record);
      const failure = await firstMatchOf(record).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).not.toBeNull();
      expect(classifyAttemptError(failure)).toBe("unique_violation");
    });

    it("classifies the unique index firing on a Prisma model insert as unique_violation", async () => {
      const record = ids[0] ?? "";
      await firstMatchOf(record);
      const failure = await prisma.spike_match
        .create({
          data: {
            leg: LEG,
            items: { create: [{ source_record_id: record, allocated_minor: 100n }] },
          },
        })
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(failure).not.toBeNull();
      expect(classifyAttemptError(failure)).toBe("unique_violation");
      expect((await auditRound(prisma)).doubleMatched).toBe(0);
    });

    it("classifies a real deadlock as deadlock", { timeout: 30_000 }, async () => {
      // Two transactions, each holding one record and asking for the other's. Postgres aborts one
      // after deadlock_timeout (1 s by default).
      const [first, second] = [ids[0] ?? "", ids[1] ?? ""];
      let holding = 0;
      let release: () => void = () => undefined;
      const bothHold = new Promise<void>((resolve) => {
        release = resolve;
      });
      const lockThenWait = (mine: string, theirs: string): Promise<void> =>
        prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM spike_record WHERE id = ${mine}::uuid FOR UPDATE`;
          holding += 1;
          if (holding === 2) release();
          await bothHold;
          await tx.$queryRaw`SELECT id FROM spike_record WHERE id = ${theirs}::uuid FOR UPDATE`;
        });

      const results = await Promise.allSettled([
        lockThenWait(first, second),
        lockThenWait(second, first),
      ]);
      const rejections = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(rejections).toHaveLength(1);
      expect(classifyAttemptError(rejections[0]?.reason)).toBe("deadlock");
    });
  });

  describe("the harness as a command", () => {
    it("runs 2 workers end to end and reports no double matches", { timeout: 90_000 }, async () => {
      const { stdout } = await run(
        process.execPath,
        [
          "--import",
          "tsx",
          "src/harness.ts",
          "--workers",
          "2",
          "--attempts",
          "120",
          "--round-size",
          "60",
          "--pool",
          "60",
          "--json",
        ],
        { cwd: PACKAGE_DIR, env: process.env, timeout: 80_000 },
      );
      const report = JSON.parse(stdout) as {
        summaries: { attempts: number; doubleMatched: number; matched: number }[];
        verdict: { pass: boolean; problems: string[] };
      };
      expect(report.verdict).toEqual({ pass: true, problems: [] });
      expect(report.summaries).toHaveLength(1);
      expect(report.summaries[0]).toMatchObject({ attempts: 120, doubleMatched: 0 });
      expect(report.summaries[0]?.matched).toBeGreaterThan(0);
    });

    it("exits with 2 and a clear message when the URL names the wrong database", async () => {
      const wrong = (url ?? "").replace(/recon_spike1/, "recon");
      await expect(
        run(process.execPath, ["--import", "tsx", "src/harness.ts"], {
          cwd: PACKAGE_DIR,
          env: { ...process.env, SPIKE_1_DATABASE_URL: wrong },
          timeout: 30_000,
        }),
      ).rejects.toMatchObject({
        code: 2,
        stderr: expect.stringContaining("must point at the database recon_spike1"),
      });
    });
  });
});
