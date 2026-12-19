// Spike 2 (T0b.9): building and starting the pg-boss instance. One full-mode instance (default
// flags: migrate, supervise and schedule all on). The send-only API instance is T0b.11.
//
// pg-boss keeps its OWN connection pool, made from a connection string, separate from Prisma's.
// `fromPrisma` is passed per call (src/enqueue.ts), never as the constructor `db`: with migrate or
// supervise on, pg-boss sends multi-statement queries, which Prisma rejects.
import { PgBoss } from "pg-boss";

export const BOSS_SCHEMA = "pgboss";
export const QUEUE_NAME = "spike2-orders";

export interface BossHandle {
  readonly boss: PgBoss;
  /** Every 'error' event pg-boss emitted. A test asserts this stays empty. */
  readonly errors: Error[];
}

/** Builds the instance and attaches the error listener. It does not connect: call startBoss. */
export function createBoss(connectionString: string, poolSize = 4): BossHandle {
  const errors: Error[] = [];
  const boss = new PgBoss({ connectionString, schema: BOSS_SCHEMA, max: poolSize });
  // Without a listener an 'error' event would crash the process (EventEmitter rule).
  boss.on("error", (error) => {
    errors.push(error);
  });
  return { boss, errors };
}

/** start() provisions the pgboss schema; a queue must exist before the first send. */
export async function startBoss(
  boss: PgBoss,
  queues: readonly string[] = [QUEUE_NAME],
): Promise<void> {
  await boss.start();
  for (const queue of queues) await boss.createQueue(queue);
}
