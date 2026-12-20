// Spike 2C (T0b.11), scenario 6: a TRANSACTIONAL worker (`work(name, { transactional: true }, ...)`).
//
// pg-boss opens one database transaction around the handler and commits the job's completion in
// it. The handler gets that transaction as its second argument (`tx`). The question under test:
// does a Prisma write inside the handler join that transaction? It cannot. Prisma uses its own
// pool and its own connection, so a Prisma write commits at once and stays committed even when the
// handler then throws and the job fails. Only statements run through `tx` are atomic with the job.
//
// The handler below makes BOTH kinds of write, so a test can see which one survives a failure:
//   effect  (spike_effect)   written through Prisma: NOT enlisted
//   partial (spike_partial)  written through `tx`:   enlisted
import type { Job } from "pg-boss";
import type { PrismaClient } from "./db.js";
import { applyEffectOnce, parseOrderPayload } from "./handlers.js";

export interface TransactionalHooks {
  /** Milliseconds to keep the transaction open after both writes, before returning or throwing. */
  readonly holdMs?: number;
  /** Throw after the writes (and the hold). The job then fails; the transaction rolls back. */
  readonly failAfterWrites?: boolean;
  /** Called once both writes are made and the hold starts. */
  readonly onWrites?: (info: { readonly ref: string; readonly jobId: string }) => void;
}

/**
 * The part of the transaction handle this spike uses. pg-boss does not export its `IDatabase`
 * type by name, so this is the structural slice of it that the handler calls.
 */
export interface TransactionHandle {
  executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

export type TransactionalHandler = (jobs: Job<unknown>[], tx: TransactionHandle) => Promise<void>;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createTransactionalHandler(
  prisma: PrismaClient,
  hooks: TransactionalHooks = {},
): TransactionalHandler {
  return async (jobs, tx) => {
    for (const job of jobs) {
      const payload = parseOrderPayload(job.data);
      if (!payload.ok) throw new Error(payload.reason);
      const { ref } = payload.value;

      // Not enlisted: its own connection, committed immediately.
      await applyEffectOnce(prisma, ref);
      // Enlisted: inside the transaction pg-boss will commit (or roll back) with the job.
      await tx.executeSql(
        "INSERT INTO spike_partial (ref) VALUES ($1) ON CONFLICT (ref) DO NOTHING",
        [ref],
      );

      hooks.onWrites?.({ ref, jobId: job.id });
      if (hooks.holdMs !== undefined && hooks.holdMs > 0) await sleep(hooks.holdMs);
      if (hooks.failAfterWrites === true) throw new Error("handler failed after its writes");
    }
  };
}

export interface OpenTransaction {
  readonly state: string;
  readonly ageSeconds: number;
}

/**
 * Transactions currently open in this database, from the outside (pg_stat_activity). A
 * transactional handler that is waiting shows up as `idle in transaction`: a connection held for
 * as long as the handler runs. Pass a separate client, never the pool under test.
 */
export async function readOpenTransactions(
  observer: PrismaClient,
  applicationName: string,
): Promise<OpenTransaction[]> {
  const rows = await observer.$queryRaw<{ state: string; age: number }[]>`
    SELECT state::text AS state, extract(epoch FROM (now() - xact_start))::float8 AS age
    FROM pg_stat_activity
    WHERE datname = current_database() AND application_name = ${applicationName}
      AND xact_start IS NOT NULL AND pid <> pg_backend_pid()`;
  return rows.map((row) => ({ state: row.state, ageSeconds: row.age }));
}
