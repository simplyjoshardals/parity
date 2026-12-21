// Spike 2D (T0b.12): the fallback from ARCHITECTURE.md 3.7, "outbox plus pg-boss relay". The outbox
// row is still written in the business transaction, but the relay does not run the work: it hands
// the row to pg-boss with `send`, and pg-boss does the retries, expiry and dead letter.
//
// The cost is a window the outbox alone does not have. `send` is a separate write on pg-boss's own
// connection, so a relay that dies AFTER the send and BEFORE the row is marked done sends the job
// again when its lease runs out. Two defences, both tested: the handler is idempotent (it already
// has to be), and the send can carry a singleton key built from the outbox row id.
import type { PgBoss } from "pg-boss";
import { parseOrderPayload } from "./handlers.js";
import type { OutboxHandler } from "./outbox-relay.js";

export interface BossRelayOptions {
  /** The pg-boss queue that runs the work. It must exist. */
  readonly targetQueue: string;
  /**
   * Send with `singletonKey` = the outbox row id and a one-hour window. A second send for the same
   * row then returns null, which the relay reads as "already handed over". Best effort only: it is
   * a time slot (2B), so a retry in the next slot would send again.
   */
  readonly dedupe: boolean;
}

const DEDUPE_WINDOW_SECONDS = 3600;

export function createBossRelayHandler(boss: PgBoss, options: BossRelayOptions): OutboxHandler {
  return async (row) => {
    const payload = parseOrderPayload(row.payload);
    if (!payload.ok) throw new Error(payload.reason);

    const jobId = await boss.send(
      options.targetQueue,
      { ...payload.value },
      options.dedupe ? { singletonKey: row.id, singletonSeconds: DEDUPE_WINDOW_SECONDS } : {},
    );
    // Null with dedupe is how pg-boss refuses a second job for the key. pg-boss does not say why it
    // returned null, so without dedupe a null is a real failure and the row is retried.
    if (jobId === null && !options.dedupe) throw new Error("pg-boss did not create a job");
  };
}
