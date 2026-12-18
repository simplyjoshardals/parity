// Database tests for Spike 1 (T0b.7). They need SPIKE_1_DATABASE_URL (a throwaway database named
// recon_spike1, see docs/SETUP.md, "Spike 1") and skip themselves without it. Everything is in ONE
// file because every test rebuilds the same three tables: two files in parallel would drop each
// other's tables (`test:db` also passes --no-file-parallelism, as the spike-3 tests do).
import { execFile } from "node:child_process";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { auditRound } from "../src/audit.js";
import { createSpikePrismaClient, type PrismaClient, type Tx } from "../src/db.js";
import { describeSpikeDatabaseUrlError, parseSpikeDatabaseUrl } from "../src/env.js";
import { OptimisticConflictError, classifyAttemptError, signalsOf } from "../src/errors.js";
import { defaultSleep, runWithRetry, type RetryPolicy } from "../src/retry.js";
import { INDEX_NAME, loadRecordIds, prepareDatabase, resetMatches } from "../src/setup.js";
import { runAttempt } from "../src/attempt.js";
import { advisoryLock, lockRecords } from "../src/strategies/advisory-lock.js";
import { forUpdateOrdered } from "../src/strategies/for-update-ordered.js";
import { indexOnly } from "../src/strategies/index-only.js";
import {
  bumpVersions,
  optimisticVersion,
  type VersionedRow,
} from "../src/strategies/optimistic-version.js";
import { serializableRetry } from "../src/strategies/serializable-retry.js";
import { anyAlreadyMatched, createMatch } from "../src/strategies/shared.js";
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
    // 24 connections: the concurrency tests run up to 20 attempts at once in this one process.
    prisma = createSpikePrismaClient(url ?? "", 24);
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

  // ---------------------------------------------------------------------------------------------
  // T0b.8: strategies 2 to 5.
  // ---------------------------------------------------------------------------------------------

  /** A patient retry policy: the same retry path the workers use, with a short back-off. */
  const patient: RetryPolicy = {
    maxRetries: 25,
    baseDelayMs: 2,
    sleep: defaultSleep,
    random: Math.random,
  };
  const attemptWithRetry = (strategy: Strategy, recordIds: readonly string[]) =>
    runWithRetry(() => attempt(strategy, recordIds), patient);

  const dropIndex = async (): Promise<void> => {
    await prepareDatabase(prisma, { pool: 20, indexOn: false });
    ids = await loadRecordIds(prisma);
    expect(await indexExists()).toBe(false);
  };

  /** Waits until some backend is blocked on a lock while running a statement starting with `start`. */
  async function waitUntilBlocked(start: string): Promise<void> {
    const pattern = `^\\s*${start}`;
    for (let i = 0; i < 200; i += 1) {
      const rows = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ~ ${pattern}`;
      if ((rows[0]?.n ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`no statement starting with "${start}" became blocked within 5 s`);
  }

  describe.each([
    ["strategy 2 (optimistic-version)", optimisticVersion],
    ["strategy 3 (serializable-retry)", serializableRetry],
    ["strategy 5 (advisory-lock)", advisoryLock],
  ])("%s, one attempt at a time", (_label, strategy) => {
    it("matches a set of free records and writes one match with one active item per record", async () => {
      expect((await attempt(strategy, ids.slice(0, 3))).status).toBe("matched");
      expect(await auditRound(prisma)).toEqual({
        doubleMatched: 0,
        matches: 1,
        activeItems: 3,
        emptyMatches: 0,
      });
    });

    it("allocates each record's whole amount", async () => {
      await attempt(strategy, ids.slice(0, 2));
      const rows = await prisma.$queryRaw<{ ok: boolean }[]>`
        SELECT bool_and(i.allocated_minor = r.amount_minor) AS ok
        FROM spike_match_item i JOIN spike_record r ON r.id = i.source_record_id`;
      expect(rows[0]?.ok).toBe(true);
    });

    it("rejects a second match that shares even one record, and writes nothing", async () => {
      await attempt(strategy, ids.slice(0, 2));
      const outcome = await attempt(strategy, [ids[1] ?? "", ids[5] ?? ""]);
      expect(outcome).toEqual({ status: "rejected", reason: "already_matched" });
      expect(await auditRound(prisma)).toMatchObject({ matches: 1, activeItems: 2 });
    });

    it("allows a disjoint match", async () => {
      await attempt(strategy, ids.slice(0, 2));
      expect((await attempt(strategy, ids.slice(2, 4))).status).toBe("matched");
    });

    it("rejects a record that does not exist, even when the others are free", async () => {
      const missing = "00000000-0000-4000-8000-000000000000";
      const outcome = await attempt(strategy, [ids[0] ?? "", missing]);
      expect(outcome).toEqual({ status: "rejected", reason: "record_not_found" });
      expect((await auditRound(prisma)).matches).toBe(0);
    });

    it("treats the same id listed twice as one record", async () => {
      const id = ids[0] ?? "";
      expect((await attempt(strategy, [id, id])).status).toBe("matched");
      expect((await auditRound(prisma)).activeItems).toBe(1);
    });
  });

  describe("strategy 4 (index-only), one attempt at a time", () => {
    it("matches a set of free records", async () => {
      expect((await attempt(indexOnly, ids.slice(0, 3))).status).toBe("matched");
      expect(await auditRound(prisma)).toMatchObject({ matches: 1, activeItems: 3 });
    });

    it("does not look first: a record that is already matched is stopped by the index", async () => {
      await attempt(indexOnly, ids.slice(0, 2));
      const failure = await attempt(indexOnly, [ids[1] ?? "", ids[5] ?? ""]).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).not.toBeNull();
      expect(classifyAttemptError(failure)).toBe("unique_violation");
      // The whole attempt rolled back: the free record ids[5] was not matched either.
      expect(await auditRound(prisma)).toMatchObject({ matches: 1, activeItems: 2 });
    });

    it("still rejects a record that does not exist", async () => {
      const missing = "00000000-0000-4000-8000-000000000000";
      const outcome = await attempt(indexOnly, [ids[0] ?? "", missing]);
      expect(outcome).toEqual({ status: "rejected", reason: "record_not_found" });
    });

    it("declares unique_violation as expected and nothing else", () => {
      expect(indexOnly.expectedFailures).toEqual(["unique_violation"]);
      for (const other of [optimisticVersion, serializableRetry, advisoryLock, forUpdateOrdered]) {
        expect(other.expectedFailures).toEqual([]);
      }
    });
  });

  describe("strategies 2, 3 and 5, concurrent attempts on the SAME records (with the retry path)", () => {
    const contenders = 12;
    const race = (strategy: Strategy) =>
      Promise.all(
        Array.from({ length: contenders }, () => attemptWithRetry(strategy, ids.slice(0, 3))),
      );

    describe.each([
      ["optimistic-version", optimisticVersion],
      ["serializable-retry", serializableRetry],
      ["advisory-lock", advisoryLock],
    ])("%s", (_label, strategy) => {
      it("lets exactly one win and answers the rest as already matched (index on)", async () => {
        const results = await race(strategy);
        const outcomes = results.map((r) => {
          if (!r.ok) throw new Error(`an attempt failed with ${r.kind} after its retries`);
          return r.value;
        });
        expect(outcomes.filter((o) => o.status === "matched")).toHaveLength(1);
        expect(outcomes.filter((o) => o.status === "rejected")).toHaveLength(contenders - 1);
        expect(await auditRound(prisma)).toMatchObject({ doubleMatched: 0, matches: 1 });
      });

      it("lets exactly one win with the unique index DROPPED: the strategy alone is enough", async () => {
        await dropIndex();
        const results = await race(strategy);
        const outcomes = results.map((r) => {
          if (!r.ok) throw new Error(`an attempt failed with ${r.kind} after its retries`);
          return r.value;
        });
        expect(outcomes.filter((o) => o.status === "matched")).toHaveLength(1);
        expect(await auditRound(prisma)).toMatchObject({ doubleMatched: 0, matches: 1 });
      });
    });
  });

  describe("strategy 4 (index-only), concurrent attempts on the SAME records", () => {
    // 20 writers, as in DATA_MODEL.md's suite ("20 concurrent writers yield exactly one match"),
    // repeated here through Prisma as ARCHITECTURE.md section 9 asks for strategy 4.
    const contenders = 20;
    const race = () =>
      Promise.allSettled(
        Array.from({ length: contenders }, () => attempt(indexOnly, ids.slice(0, 3))),
      );

    it("lets exactly one win; every loser fails with a unique violation (index on)", async () => {
      const results = await race();
      const won = results.filter((r) => r.status === "fulfilled");
      const lost = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(won).toHaveLength(1);
      expect(lost).toHaveLength(contenders - 1);
      for (const failure of lost) {
        expect(classifyAttemptError(failure.reason)).toBe("unique_violation");
      }
      expect(await auditRound(prisma)).toMatchObject({ doubleMatched: 0, matches: 1 });
    });

    it("protects nothing with the index DROPPED: every attempt matches, and the auditor sees it", async () => {
      await dropIndex();
      const results = await race();
      expect(results.every((r) => r.status === "fulfilled")).toBe(true);
      const audit = await auditRound(prisma);
      expect(audit.matches).toBe(contenders);
      expect(audit.doubleMatched).toBe(3); // each of the three records is in twenty active matches
    });
  });

  describe("strategy 2 (optimistic-version), the compare-and-swap", () => {
    const readVersions = async (tx: Tx, recordIds: readonly string[]): Promise<VersionedRow[]> =>
      tx.$queryRaw<VersionedRow[]>`
        SELECT id, amount_minor, version FROM spike_record WHERE id = ANY(${recordIds}::uuid[])`;
    const versionsOf = async (recordIds: readonly string[]): Promise<number[]> => {
      const rows = await prisma.$queryRaw<{ version: number }[]>`
        SELECT version FROM spike_record WHERE id = ANY(${recordIds}::uuid[]) ORDER BY id`;
      return rows.map((row) => row.version);
    };

    it("bumps every version once and reports how many rows it changed", async () => {
      const two = ids.slice(0, 2);
      const updated = await prisma.$transaction(async (tx) =>
        bumpVersions(tx, await readVersions(tx, two)),
      );
      expect(updated).toBe(2);
      expect(await versionsOf(two)).toEqual([2, 2]);
    });

    it("changes nothing for a version that is no longer current", async () => {
      const [id] = ids;
      const stale: VersionedRow = { id: id ?? "", amount_minor: 100n, version: 7 };
      const updated = await prisma.$transaction((tx) => bumpVersions(tx, [stale]));
      expect(updated).toBe(0);
      expect(await versionsOf([id ?? ""])).toEqual([1]);
    });

    it("updates 0 rows when another transaction bumped the version first, after waiting for it", async () => {
      const two = ids.slice(0, 2);
      let releaseFirst: () => void = () => undefined;
      const firstMayCommit = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let firstHolds: () => void = () => undefined;
      const firstHasBumped = new Promise<void>((resolve) => {
        firstHolds = resolve;
      });

      const first = prisma.$transaction(async (tx) => {
        const rows = await readVersions(tx, two);
        await bumpVersions(tx, rows);
        firstHolds();
        await firstMayCommit; // holds its row locks, uncommitted
      });
      await firstHasBumped;

      // The second transaction read the same version before the first committed.
      const second = prisma.$transaction(async (tx) => {
        const stale = two.map((id) => ({ id, amount_minor: 100n, version: 1 }));
        return bumpVersions(tx, stale);
      });
      await waitUntilBlocked("UPDATE spike_record");
      releaseFirst();
      await first;
      expect(await second).toBe(0);
      expect(await versionsOf(two)).toEqual([2, 2]);
    });

    it("throws a conflict that is classified as retryable, and rolls everything back", async () => {
      const two = ids.slice(0, 2);
      let releaseHolder: () => void = () => undefined;
      const holderMayCommit = new Promise<void>((resolve) => {
        releaseHolder = resolve;
      });
      let holderHolds: () => void = () => undefined;
      const holderHasBumped = new Promise<void>((resolve) => {
        holderHolds = resolve;
      });
      // Somebody else bumps the first record's version and has not committed yet...
      const holder = prisma.$transaction(async (tx) => {
        await bumpVersions(tx, await readVersions(tx, [two[0] ?? ""]));
        holderHolds();
        await holderMayCommit;
      });
      await holderHasBumped;

      // ...so the attempt reads version 1, passes the re-check, and blocks in its UPDATE.
      const pending = attempt(optimisticVersion, two).then(
        () => null,
        (error: unknown) => error,
      );
      await waitUntilBlocked("UPDATE spike_record");
      releaseHolder();
      await holder;

      const failure = await pending;
      expect(failure).toBeInstanceOf(OptimisticConflictError);
      expect(classifyAttemptError(failure)).toBe("serialization_failure");
      // Nothing of the attempt survived: no match, and the second record's version did not move.
      expect((await auditRound(prisma)).matches).toBe(0);
      expect(await versionsOf(two)).toEqual([2, 1]);
      // And a retry of the same attempt now succeeds.
      expect((await attempt(optimisticVersion, two)).status).toBe("matched");
    });
  });

  describe("strategy 3 (serializable-retry), real serialization failures", () => {
    // Two transactions both look at one record, both see it free, both match it. Neither lock nor
    // index is involved in the READ, so only SSI (or the index, on write) can stop the second.
    async function writeSkew(): Promise<PromiseSettledResult<AttemptOutcome>[]> {
      const record = ids[0] ?? "";
      let looked = 0;
      let release: () => void = () => undefined;
      const bothLooked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const one = (): Promise<AttemptOutcome> =>
        prisma.$transaction(
          async (tx) => {
            const matched = await anyAlreadyMatched(tx, [record], LEG);
            looked += 1;
            if (looked === 2) release();
            await bothLooked;
            if (matched) return { status: "rejected", reason: "already_matched" };
            return createMatch(tx, LEG, [{ id: record, amount_minor: 100n }]);
          },
          { isolationLevel: "Serializable" },
        );
      return Promise.allSettled([one(), one()]);
    }

    it("aborts one of two transactions that both saw the record free, with a failure the classifier retries (index on)", async () => {
      const results = await writeSkew();
      const lost = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(lost).toHaveLength(1);
      // Prints the kind: if Postgres reports 23505 here instead of 40001, this fails and says so.
      expect(classifyAttemptError(lost[0]?.reason)).toBe("serialization_failure");
      expect(await auditRound(prisma)).toMatchObject({ doubleMatched: 0, matches: 1 });
    });

    it("does the same with the unique index DROPPED: SSI alone stops the second", async () => {
      await dropIndex();
      const results = await writeSkew();
      const lost = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(lost).toHaveLength(1);
      expect(classifyAttemptError(lost[0]?.reason)).toBe("serialization_failure");
      expect(await auditRound(prisma)).toMatchObject({ doubleMatched: 0, matches: 1 });
    });
  });

  describe("strategy 5 (advisory-lock), the locks themselves", () => {
    const advisoryHeld = async (tx: Tx): Promise<number> => {
      const rows = await tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_locks
        WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted`;
      return rows[0]?.n ?? 0;
    };

    it("takes one lock per distinct record, returns the ids sorted, and frees them at commit", async () => {
      const wanted = [ids[3] ?? "", ids[1] ?? "", ids[3] ?? "", ids[2] ?? ""];
      let locked: string[] = [];
      let heldInside = 0;
      await prisma.$transaction(async (tx) => {
        locked = await lockRecords(tx, wanted);
        heldInside = await advisoryHeld(tx);
      });
      expect(locked).toEqual([...new Set(wanted)].sort());
      expect(heldInside).toBe(3);
      const after = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND granted`;
      expect(after[0]?.n).toBe(0);
    });

    it("makes a second transaction wait for the first, whatever order it asks in", async () => {
      const [a, b] = [ids[0] ?? "", ids[1] ?? ""];
      let release: () => void = () => undefined;
      const mayCommit = new Promise<void>((resolve) => {
        release = resolve;
      });
      let holds: () => void = () => undefined;
      const holding = new Promise<void>((resolve) => {
        holds = resolve;
      });
      const first = prisma.$transaction(async (tx) => {
        await lockRecords(tx, [a, b]);
        holds();
        await mayCommit;
      });
      await holding;

      let secondDone = false;
      const second = prisma
        .$transaction((tx) => lockRecords(tx, [b, a]))
        .then(() => {
          secondDone = true;
        });
      await waitUntilBlocked("SELECT count");
      expect(secondDone).toBe(false);
      release();
      await first;
      await second;
      expect(secondDone).toBe(true);
    });

    it("never deadlocks when the same records are requested in opposite orders", async () => {
      const [a, b] = [ids.slice(0, 4), ids.slice(0, 4).reverse()];
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, index) =>
          attemptWithRetry(advisoryLock, index % 2 === 0 ? a : b),
        ),
      );
      for (const result of results) {
        expect(result.ok).toBe(true);
        expect(result.retries).toEqual([]); // not even a retried deadlock
      }
      expect(await auditRound(prisma)).toMatchObject({ doubleMatched: 0, matches: 1 });
    });
  });

  describe("Also test (ARCHITECTURE.md section 9): SKIP LOCKED and transaction timeouts", () => {
    it("FOR UPDATE SKIP LOCKED through $queryRaw skips rows another transaction holds, without waiting", async () => {
      const held = ids.slice(0, 2);
      let release: () => void = () => undefined;
      const mayCommit = new Promise<void>((resolve) => {
        release = resolve;
      });
      let holds: () => void = () => undefined;
      const holding = new Promise<void>((resolve) => {
        holds = resolve;
      });
      const holder = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM spike_record WHERE id = ANY(${held}::uuid[]) ORDER BY id FOR UPDATE`;
        holds();
        await mayCommit;
      });
      await holding;

      const claimed = await prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM spike_record ORDER BY id LIMIT 5 FOR UPDATE SKIP LOCKED`;
        return rows.map((row) => row.id);
      });
      // It answered while the holder was still open, and none of the held rows is in its answer.
      expect(claimed).toHaveLength(5);
      for (const id of held) expect(claimed).not.toContain(id);

      release();
      await holder;
    });

    it(
      "a transaction past its timeout fails as transaction_timeout and writes nothing",
      { timeout: 20_000 },
      async () => {
        const failure = await prisma
          .$transaction(
            async (tx) => {
              await createMatch(tx, LEG, [{ id: ids[0] ?? "", amount_minor: 100n }]);
              await tx.$queryRaw`SELECT 1 AS slept FROM pg_sleep(1.5)`;
              await tx.$queryRaw`SELECT 1 AS still_alive`;
            },
            { timeout: 500 },
          )
          .then(
            () => null,
            (error: unknown) => error,
          );
        expect(failure).not.toBeNull();
        expect(classifyAttemptError(failure)).toBe("transaction_timeout");
        expect((await auditRound(prisma)).matches).toBe(0);
      },
    );

    it(
      "Prisma's timeout does NOT interrupt a statement that is waiting for a lock: the error comes when the lock is freed",
      { timeout: 30_000 },
      async () => {
        const [id] = ids;
        let release: () => void = () => undefined;
        const mayCommit = new Promise<void>((resolve) => {
          release = resolve;
        });
        let holds: () => void = () => undefined;
        const holding = new Promise<void>((resolve) => {
          holds = resolve;
        });
        const holder = prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT id FROM spike_record WHERE id = ${id}::uuid FOR UPDATE`;
            holds();
            await mayCommit;
          },
          { timeout: 25_000 },
        );
        await holding;

        let settled = false;
        const started = performance.now();
        const waiter = prisma
          .$transaction(
            (tx) => tx.$queryRaw`SELECT id FROM spike_record WHERE id = ${id}::uuid FOR UPDATE`,
            { timeout: 500 },
          )
          .then(
            () => null,
            (error: unknown) => error,
          )
          .finally(() => {
            settled = true;
          });

        // Three times the waiter's 500 ms timeout later, it is still stuck in the lock queue.
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        expect(settled).toBe(false);
        release();
        await holder;
        const failure = await waiter;
        expect(classifyAttemptError(failure)).toBe("transaction_timeout");
        expect(performance.now() - started).toBeGreaterThanOrEqual(1_500);
      },
    );

    it(
      "a lock_timeout set inside the transaction does bound the wait, and Postgres reports 55P03",
      { timeout: 30_000 },
      async () => {
        const [id] = ids;
        let release: () => void = () => undefined;
        const mayCommit = new Promise<void>((resolve) => {
          release = resolve;
        });
        let holds: () => void = () => undefined;
        const holding = new Promise<void>((resolve) => {
          holds = resolve;
        });
        const holder = prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM spike_record WHERE id = ${id}::uuid FOR UPDATE`;
          holds();
          await mayCommit;
        });
        await holding;

        const started = performance.now();
        const failure = await prisma
          .$transaction(async (tx) => {
            await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '300ms'");
            await tx.$queryRaw`SELECT id FROM spike_record WHERE id = ${id}::uuid FOR UPDATE`;
          })
          .then(
            () => null,
            (error: unknown) => error,
          );
        const waited = performance.now() - started;
        expect(failure).not.toBeNull();
        expect(waited).toBeLessThan(2_000);
        // The holder is still open and unaffected; the waiter is gone.
        release();
        await holder;
        // 55P03 (lock_not_available) is a Postgres code of its own. It has no kind in
        // src/types.ts yet, so today it counts as `unknown`: whoever adopts lock_timeout (T4b)
        // must classify it first. This test pins both facts.
        expect(signalsOf(failure)).toContain("55P03");
        expect(classifyAttemptError(failure)).toBe("unknown");
      },
    );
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
