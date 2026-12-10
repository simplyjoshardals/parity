import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../src/client.js";
import { recordHeartbeat, removeHeartbeat } from "../src/worker-heartbeat.js";

// Runs the heartbeat repository against a REAL database: the scratch database `recon_suite`, connected
// as the WORKER's own login (recon_worker_login), because the API's login may only read this table.
//
// Skips itself when SUITE_WORKER_DATABASE_URL is not set, so plain `pnpm test` needs no database.
// `pnpm test:db` sets it. Unlike the records tests these COMMIT rows (a rolled-back transaction would
// freeze now(), and the point is to watch last_seen_at move), so every row uses a unique id that
// this file deletes again. Nothing is left behind for the 84 checks.

const url = process.env["SUITE_WORKER_DATABASE_URL"];
const prisma = url ? createPrismaClient(url) : undefined;
const created: string[] = [];

function client() {
  if (!prisma) throw new Error("SUITE_WORKER_DATABASE_URL is not set");
  return prisma;
}

function newId(): string {
  const id = `test-heartbeat-${randomUUID()}`;
  created.push(id);
  return id;
}

afterAll(async () => {
  if (!prisma) return;
  for (const id of created) await removeHeartbeat(prisma, id);
  await prisma.$disconnect();
});

type Row = { started_at: string; last_seen_at: string; details: unknown };

async function readRow(workerId: string): Promise<Row | undefined> {
  const rows = await client().$queryRaw<Row[]>`
    SELECT to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS started_at,
           to_char(last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS last_seen_at,
           details
      FROM worker_heartbeat WHERE worker_id = ${workerId}`;
  return rows[0];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!url)("worker heartbeat against the scratch database, as the worker login", () => {
  it("the first beat inserts a row with both timestamps set and the details stored", async () => {
    const workerId = newId();
    await recordHeartbeat(client(), { workerId, details: { pid: 4242, hostname: "box" } });

    const row = await readRow(workerId);
    expect(row).toBeDefined();
    expect(row?.started_at).toBe(row?.last_seen_at);
    expect(row?.details).toEqual({ pid: 4242, hostname: "box" });
  });

  it("a later beat moves last_seen_at forward and leaves started_at alone", async () => {
    const workerId = newId();
    await recordHeartbeat(client(), { workerId, details: { pid: 1 } });
    const first = await readRow(workerId);
    await sleep(50);
    await recordHeartbeat(client(), { workerId, details: { pid: 1 } });
    const second = await readRow(workerId);

    expect(second?.started_at).toBe(first?.started_at);
    expect(first?.last_seen_at).toBeDefined();
    expect(second?.last_seen_at).toBeDefined();
    // Both are fixed-width UTC strings, so comparing them as text compares them in time.
    expect((second?.last_seen_at ?? "") > (first?.last_seen_at ?? "")).toBe(true);
  });

  it("many beats for one id stay one row", async () => {
    const workerId = newId();
    await Promise.all([1, 2, 3, 4].map(() => recordHeartbeat(client(), { workerId, details: {} })));

    const rows = await client().$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM worker_heartbeat WHERE worker_id = ${workerId}`;
    expect(rows[0]?.n).toBe(1);
  });

  it("removeHeartbeat deletes only its own row, and a missing row is not an error", async () => {
    const mine = newId();
    const other = newId();
    await recordHeartbeat(client(), { workerId: mine, details: {} });
    await recordHeartbeat(client(), { workerId: other, details: {} });

    await removeHeartbeat(client(), mine);
    await removeHeartbeat(client(), mine);

    expect(await readRow(mine)).toBeUndefined();
    expect(await readRow(other)).toBeDefined();
  });

  it("the database refuses a blank worker id (its CHECK), so a bad id fails loudly", async () => {
    await expect(recordHeartbeat(client(), { workerId: "  ", details: {} })).rejects.toThrow();
  });
});
