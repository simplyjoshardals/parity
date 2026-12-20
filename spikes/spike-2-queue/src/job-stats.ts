// Spike 2C (T0b.11): the job state names and the queue-statistics source for /ops/jobs*.
//
// pg-boss has six job states. "Dead letter" is NOT one of them: a dead-lettered job is a copy that
// sits in the dead-letter QUEUE in state `created` (see RESULT.md 2B, finding 4). So /ops/jobs has
// to ask about a pair, (queue, state), and not about a state alone.
//
// Source of the counts: plain SQL on pgboss.job, grouped by state. Three reasons it beats the
// alternatives (measured in test/spike-2c.db.test.ts):
//   - it is exact, at the moment of the read;
//   - the API role can run it with the SELECT it already needs to send a job. boss.getQueueStats()
//     refreshes a cache on pgboss.queue, so it needs UPDATE there, and the API would stop being
//     insert-only;
//   - the cached counts on the queue row are only as fresh as the worker's last monitor pass.
// A caveat, not measured here: the query scans the queue's retained rows. Retention bounds that.
import type { JobWithMetadata } from "pg-boss";
import type { PrismaClient } from "./db.js";

export const JOB_STATES = [
  "created",
  "retry",
  "active",
  "completed",
  "cancelled",
  "failed",
] as const;
export type JobState = (typeof JOB_STATES)[number];

// A compile-time check: if pg-boss adds, removes or renames a state, this stops compiling.
type IsSame<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
export type JobStatesMatchPgBoss = Assert<IsSame<JobState, JobWithMetadata["state"]>>;

export function parseJobState(value: unknown): JobState | null {
  return JOB_STATES.find((state) => state === value) ?? null;
}

export type StateCounts = Readonly<Record<JobState, number>>;

export function emptyStateCounts(): Record<JobState, number> {
  return { created: 0, retry: 0, active: 0, completed: 0, cancelled: 0, failed: 0 };
}

export type StateRow = { readonly state: string; readonly n: number };

export type StateCountsError = {
  /** The database holds a state this code does not know: pg-boss changed. Fail loudly. */
  readonly kind: "unknown_state";
  readonly state: string;
};

export type StateCountsResult =
  | { readonly ok: true; readonly counts: StateCounts; readonly total: number }
  | { readonly ok: false; readonly error: StateCountsError };

/** Turns grouped rows into a full record. Every state is present, with 0 when there are no rows. */
export function toStateCounts(rows: readonly StateRow[]): StateCountsResult {
  const counts = emptyStateCounts();
  let total = 0;
  for (const row of rows) {
    const state = parseJobState(row.state);
    if (state === null) return { ok: false, error: { kind: "unknown_state", state: row.state } };
    counts[state] += row.n;
    total += row.n;
  }
  return { ok: true, counts, total };
}

/** The exact counts of one queue, by state. Runs as whatever login the client uses. */
export async function readStateCounts(
  prisma: PrismaClient,
  queue: string,
): Promise<StateCountsResult> {
  const rows = await prisma.$queryRaw<StateRow[]>`
    SELECT state::text AS state, count(*)::int AS n
    FROM pgboss.job WHERE name = ${queue} GROUP BY state`;
  return toStateCounts(rows);
}

/** The state labels the database itself defines, for a test to compare with JOB_STATES. */
export async function readDatabaseStateLabels(prisma: PrismaClient): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ label: string }[]>`
    SELECT e.enumlabel::text AS label
    FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'pgboss' AND t.typname = 'job_state'
    ORDER BY e.enumsortorder`;
  return rows.map((row) => row.label);
}

/** The counts pg-boss keeps on the queue row (what getQueueStats serves). Cached, not exact. */
export interface CachedQueueCounts {
  readonly deferred: number;
  readonly queued: number;
  readonly ready: number;
  readonly active: number;
  readonly failed: number;
  readonly total: number;
  readonly monitoredAt: Date | null;
}

export async function readCachedQueueCounts(
  prisma: PrismaClient,
  queue: string,
): Promise<CachedQueueCounts | null> {
  const rows = await prisma.$queryRaw<
    {
      deferred: number;
      queued: number;
      ready: number;
      active: number;
      failed: number;
      total: number;
      monitored_at: Date | null;
    }[]
  >`
    SELECT deferred_count::int AS deferred, queued_count::int AS queued, ready_count::int AS ready,
           active_count::int AS active, failed_count::int AS failed, total_count::int AS total,
           monitor_on AS monitored_at
    FROM pgboss.queue WHERE name = ${queue}`;
  const row = rows[0];
  if (row === undefined) return null;
  return {
    deferred: row.deferred,
    queued: row.queued,
    ready: row.ready,
    active: row.active,
    failed: row.failed,
    total: row.total,
    monitoredAt: row.monitored_at,
  };
}
