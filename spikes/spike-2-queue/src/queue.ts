// Spike 2 (T0b.9): building and starting the pg-boss instance. One full-mode instance (default
// flags: migrate, supervise and schedule all on). The send-only API instance is T0b.11.
//
// T0b.10 adds per-queue options (retry, backoff, expiry, dead letter, policy) and short supervise
// intervals for tests, because crash recovery and dead-lettering are done by the supervisor, which
// runs every 60 seconds by default.
//
// pg-boss keeps its OWN connection pool, made from a connection string, separate from Prisma's.
// `fromPrisma` is passed per call (src/enqueue.ts), never as the constructor `db`: with migrate or
// supervise on, pg-boss sends multi-statement queries, which Prisma rejects.
import { PgBoss, type Queue } from "pg-boss";

export const BOSS_SCHEMA = "pgboss";
export const QUEUE_NAME = "spike2-orders";

export interface BossHandle {
  readonly boss: PgBoss;
  /** Every 'error' event pg-boss emitted. A test asserts this stays empty. */
  readonly errors: Error[];
}

/** Seconds between the supervisor's passes (expiry, retry and dead-letter moves). Default is 60. */
export interface BossTuning {
  readonly superviseIntervalSeconds?: number;
  readonly monitorIntervalSeconds?: number;
}

/** A queue to create at start-up: its name and the options every job in it inherits. */
export interface QueueSpec {
  readonly name: string;
  readonly options?: Omit<Queue, "name">;
}

/** Builds the instance and attaches the error listener. It does not connect: call startBoss. */
export function createBoss(
  connectionString: string,
  poolSize = 4,
  tuning: BossTuning = {},
): BossHandle {
  const errors: Error[] = [];
  const boss = new PgBoss({ connectionString, schema: BOSS_SCHEMA, max: poolSize, ...tuning });
  // Without a listener an 'error' event would crash the process (EventEmitter rule).
  boss.on("error", (error) => {
    errors.push(error);
  });
  return { boss, errors };
}

/** start() provisions the pgboss schema; a queue must exist before the first send. */
export async function startBoss(
  boss: PgBoss,
  queues: readonly (string | QueueSpec)[] = [QUEUE_NAME],
): Promise<void> {
  await boss.start();
  for (const queue of queues) {
    if (typeof queue === "string") await boss.createQueue(queue);
    else await boss.createQueue(queue.name, queue.options);
  }
}

// ---------------------------------------------------------------------------------------------
// Spike 2C (T0b.11): the three modes a pg-boss instance runs in once the runtime logins are not
// superusers. `createBoss` above is the 2A/2B "everything on" instance and stays as it was.
//
//   provision  the owner-run install step. Creates the pgboss tables and the queues. It is the
//              only mode that migrates. It does NOT create the schema (createSchema false): that
//              statement is CREATE SCHEMA IF NOT EXISTS, which PostgreSQL permission-checks
//              against the DATABASE before it looks at whether the schema exists, so it fails for
//              any login without CREATE on the database even when the schema is already there.
//              Infrastructure creates the schema once, owned by recon_owner (src/privileges.ts).
//   worker     the worker process: runs jobs and supervises (retries, expiry, dead letter, queue
//              counts, retention). No migration, no cron (see the comment on `schedule` below).
//   send_only  the API process: may only insert jobs. No migration, no supervision, no cron.
//
// All three keep createSchema false. Workers and the API never migrate, so a schema that is
// missing or behind makes start() fail loudly (a version check), which is what we want.
// ---------------------------------------------------------------------------------------------
export const BOSS_MODES = ["provision", "worker", "send_only"] as const;
export type BossMode = (typeof BOSS_MODES)[number];

export interface BossModeFlags {
  readonly migrate: boolean;
  readonly supervise: boolean;
  readonly schedule: boolean;
  readonly registerInstance: boolean;
  readonly reindex: boolean;
}

export const BOSS_MODE_FLAGS: Readonly<Record<BossMode, BossModeFlags>> = {
  // registerInstance false: nobody reads the registry during the install, and a one-off process
  // should not leave a row behind.
  provision: {
    migrate: true,
    supervise: false,
    schedule: false,
    registerInstance: false,
    reindex: false,
  },
  // schedule false: cron needs more grants (the schedule table) that no test here has exercised.
  // Turn it on only together with a test that runs it under recon_worker. reindex false: a rebuild
  // is DDL, so it needs the table owner; it belongs in an owner-run maintenance step, not here.
  worker: {
    migrate: false,
    supervise: true,
    schedule: false,
    registerInstance: true,
    reindex: false,
  },
  send_only: {
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: true,
    reindex: false,
  },
};

export interface ModeOptions {
  /** pg-boss's own pool. Defaults: 2 for send_only and provision, 4 for worker. */
  readonly poolSize?: number;
  readonly tuning?: BossTuning;
  /** Labels this instance's connections in pg_stat_activity. */
  readonly applicationName?: string;
}

const DEFAULT_POOL: Readonly<Record<BossMode, number>> = {
  provision: 2,
  worker: 4,
  send_only: 2,
};

/** Builds the instance and attaches the error listener. It does not connect. */
export function createBossForMode(
  mode: BossMode,
  connectionString: string,
  options: ModeOptions = {},
): BossHandle {
  const flags = BOSS_MODE_FLAGS[mode];
  const errors: Error[] = [];
  const boss = new PgBoss({
    connectionString,
    schema: BOSS_SCHEMA,
    max: options.poolSize ?? DEFAULT_POOL[mode],
    createSchema: false,
    migrate: flags.migrate,
    supervise: flags.supervise,
    schedule: flags.schedule,
    registerInstance: flags.registerInstance,
    reindex: flags.reindex,
    ...(options.applicationName === undefined ? {} : { application_name: options.applicationName }),
    ...options.tuning,
  });
  boss.on("error", (error) => {
    errors.push(error);
  });
  return { boss, errors };
}
