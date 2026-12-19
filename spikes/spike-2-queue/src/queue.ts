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
