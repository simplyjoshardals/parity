// Spike 2C (T0b.11), scenario 7: the API under a burst of webhook-shaped requests.
//
// The real webhook route does not exist yet (T8.3), so this is a stand-in with the same shape:
// validate the body, then ONE Prisma transaction that writes the business row and enqueues the job
// (createOrderWithJob, the unit from 2A). It proves how the two connection pools behave under 200
// simultaneous requests. It does NOT prove the real handler's cost, and it checks no signature
// (that is Spike 3).
import Fastify, { type FastifyInstance } from "fastify";
import type { PgBoss } from "pg-boss";
import type { PrismaClient } from "./db.js";
import { createOrderWithJob, type EnqueueError } from "./enqueue.js";
import { QUEUE_NAME } from "./queue.js";

export const WEBHOOK_PATH = "/spike/webhook";

export type WebhookBodyResult =
  | { readonly ok: true; readonly ref: string }
  | { readonly ok: false; readonly reason: "not_an_object" | "ref_missing" | "ref_invalid" };

const REF = /^[A-Za-z0-9._-]{1,64}$/;

/** The request body is external input: checked before anything touches the database. */
export function parseWebhookBody(body: unknown): WebhookBodyResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, reason: "not_an_object" };
  }
  const ref = (body as Record<string, unknown>)["ref"];
  if (ref === undefined) return { ok: false, reason: "ref_missing" };
  if (typeof ref !== "string" || !REF.test(ref)) return { ok: false, reason: "ref_invalid" };
  return { ok: true, ref };
}

/** Which HTTP status each enqueue error maps to. A replayed ref is not a failure of ours. */
export function statusForEnqueueError(error: EnqueueError): number {
  switch (error.kind) {
    case "duplicate_ref":
    case "duplicate_job":
      return 200;
    case "invalid_dedupe":
      return 400;
    case "enqueue_failed":
    case "no_job_created":
    case "transaction_failed":
      return 503;
  }
}

export interface WebhookAppOptions {
  readonly prisma: PrismaClient;
  readonly boss: PgBoss;
  readonly queue?: string;
  /**
   * Test only: keep the transaction open this long after the job is sent. It makes a small pool
   * run out on purpose, so a test can see what exhaustion looks like (the negative control).
   */
  readonly holdMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function buildWebhookApp(options: WebhookAppOptions): FastifyInstance {
  const app = Fastify({ logger: false });
  const queue = options.queue ?? QUEUE_NAME;
  const hold = options.holdMs;

  app.post(WEBHOOK_PATH, async (request, reply) => {
    const body = parseWebhookBody(request.body);
    if (!body.ok) return reply.code(400).send({ error: body.reason });

    const result = await createOrderWithJob(
      options.prisma,
      options.boss,
      { ref: body.ref },
      {
        queue,
        ...(hold === undefined || hold <= 0 ? {} : { afterSend: () => sleep(hold) }),
      },
    );
    if (result.ok) return reply.code(202).send({ jobId: result.jobId });
    const status = statusForEnqueueError(result.error);
    return reply.code(status).send({ error: result.error.kind });
  });
  return app;
}

// ---------------------------------------------------------------------------------------------
// Firing the burst and summarising it. The summary is a pure function so it is unit-tested.
// ---------------------------------------------------------------------------------------------

export type BurstOutcome =
  | { readonly kind: "response"; readonly status: number; readonly ms: number }
  | { readonly kind: "network_error"; readonly ms: number };

export interface BurstSummary {
  readonly total: number;
  readonly accepted: number;
  readonly clientErrors: number;
  readonly serverErrors: number;
  readonly networkErrors: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}

function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

export function summariseBurst(outcomes: readonly BurstOutcome[]): BurstSummary {
  let accepted = 0;
  let clientErrors = 0;
  let serverErrors = 0;
  let networkErrors = 0;
  for (const outcome of outcomes) {
    if (outcome.kind === "network_error") networkErrors += 1;
    else if (outcome.status >= 200 && outcome.status < 300) accepted += 1;
    else if (outcome.status >= 400 && outcome.status < 500) clientErrors += 1;
    else serverErrors += 1;
  }
  const times = outcomes.map((outcome) => outcome.ms).sort((a, b) => a - b);
  return {
    total: outcomes.length,
    accepted,
    clientErrors,
    serverErrors,
    networkErrors,
    p50Ms: percentile(times, 0.5),
    p95Ms: percentile(times, 0.95),
    maxMs: times[times.length - 1] ?? 0,
  };
}

/** Sends `count` requests at the same moment (no concurrency limit) and waits for all of them. */
export async function fireBurst(
  baseUrl: string,
  count: number,
  refPrefix: string,
): Promise<BurstOutcome[]> {
  const one = async (index: number): Promise<BurstOutcome> => {
    const started = performance.now();
    try {
      const response = await fetch(`${baseUrl}${WEBHOOK_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ref: `${refPrefix}-${index}` }),
      });
      await response.arrayBuffer();
      return { kind: "response", status: response.status, ms: performance.now() - started };
    } catch {
      return { kind: "network_error", ms: performance.now() - started };
    }
  };
  return Promise.all(Array.from({ length: count }, (_, index) => one(index)));
}

// ---------------------------------------------------------------------------------------------
// Counting connections from the outside.
// ---------------------------------------------------------------------------------------------

/** Connections per application_name at one moment, from pg_stat_activity. */
export type ConnectionCounts = Readonly<Record<string, number>>;

export async function readConnectionCounts(
  observer: PrismaClient,
  applicationNames: readonly string[],
): Promise<ConnectionCounts> {
  const rows = await observer.$queryRaw<{ name: string; n: number }[]>`
    SELECT application_name::text AS name, count(*)::int AS n
    FROM pg_stat_activity
    WHERE datname = current_database() AND application_name = ANY(${[...applicationNames]}::text[])
    GROUP BY application_name`;
  const counts: Record<string, number> = {};
  for (const name of applicationNames) counts[name] = 0;
  for (const row of rows) counts[row.name] = row.n;
  return counts;
}

export interface ConnectionSampler {
  /** Stops sampling and returns the highest count seen, per name, and the sample count. */
  stop(): Promise<{ readonly peak: ConnectionCounts; readonly samples: number }>;
}

/** Samples every `everyMs` until stopped. Use a client that is not part of the pools under test. */
export function startConnectionSampler(
  observer: PrismaClient,
  applicationNames: readonly string[],
  everyMs = 15,
): ConnectionSampler {
  const peak: Record<string, number> = {};
  for (const name of applicationNames) peak[name] = 0;
  let samples = 0;
  let running = true;
  const loop = (async () => {
    while (running) {
      const counts = await readConnectionCounts(observer, applicationNames);
      samples += 1;
      for (const name of applicationNames)
        peak[name] = Math.max(peak[name] ?? 0, counts[name] ?? 0);
      await sleep(everyMs);
    }
  })();
  return {
    async stop() {
      running = false;
      await loop;
      return { peak, samples };
    },
  };
}
