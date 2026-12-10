import type { PrismaClient } from "./client.js";

/** What a worker says about itself. `details` is free-form JSON for people reading the table. */
export type HeartbeatInput = {
  /** Unique per process start. The primary key of worker_heartbeat. */
  readonly workerId: string;
  readonly details: Readonly<Record<string, string | number>>;
};

/**
 * Says "this worker is alive" with one statement: inserts the row on the first call and moves
 * `last_seen_at` on every later one. Both timestamps come from the database clock (`now()`), so the
 * API's "no heartbeat in 30 seconds" check never depends on the worker machine's clock.
 * `started_at` is written only by the insert, so it keeps meaning "when this process started".
 *
 * Needs the worker login: recon_api can only read this table. A rejection is the driver's error;
 * callers pass it to classifyDatabaseError.
 */
export async function recordHeartbeat(
  client: Pick<PrismaClient, "$executeRaw">,
  input: HeartbeatInput,
): Promise<void> {
  const details = JSON.stringify(input.details);
  await client.$executeRaw`
    INSERT INTO worker_heartbeat (worker_id, started_at, last_seen_at, details)
    VALUES (${input.workerId}, now(), now(), ${details}::jsonb)
    ON CONFLICT (worker_id) DO UPDATE SET last_seen_at = now()`;
}

/**
 * Removes this worker's own row, so a clean shutdown shows as "worker down" at once instead of
 * 30 seconds later. Deleting a row that is already gone is not an error.
 */
export async function removeHeartbeat(
  client: Pick<PrismaClient, "$executeRaw">,
  workerId: string,
): Promise<void> {
  await client.$executeRaw`DELETE FROM worker_heartbeat WHERE worker_id = ${workerId}`;
}
