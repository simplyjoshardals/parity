// One worker process of the harness. It owns its own Prisma client and connection, so N workers
// are N real concurrent database clients (not N promises sharing one connection). It does nothing
// until the harness sends it a message, and it never reads anything but the environment's URL.
import { performance } from "node:perf_hooks";
import { runAttempt } from "./attempt.js";
import { createSpikePrismaClient, type PrismaClient } from "./db.js";
import {
  SPIKE_DATABASE_VARIABLE,
  describeSpikeDatabaseUrlError,
  parseSpikeDatabaseUrl,
} from "./env.js";
import { describeError } from "./errors.js";
import {
  childMessageSchema,
  parentMessageSchema,
  type ChildMessage,
  type ParentMessage,
} from "./messages.js";
import { createRng, deriveSeed, pickRecordSet } from "./rng.js";
import { defaultSleep, runWithRetry, type RetryPolicy } from "./retry.js";
import { emptyFailed } from "./stats.js";
import { loadRecordIds } from "./setup.js";
import { getStrategy } from "./strategies/index.js";
import type { Strategy } from "./strategies/types.js";
import type { AttemptErrorKind, Leg, RoundStats } from "./types.js";

type InitMessage = Extract<ParentMessage, { type: "init" }>;
type RoundMessage = Extract<ParentMessage, { type: "round" }>;

type WorkerState = {
  readonly prisma: PrismaClient;
  readonly ids: readonly string[];
  readonly strategy: Strategy;
  readonly leg: Leg;
  readonly seed: number;
  readonly workerIndex: number;
  readonly policy: RetryPolicy;
};

function send(message: ChildMessage): void {
  // Validate what we send too: a typo here would otherwise surface as a hang in the harness.
  const parsed = childMessageSchema.parse(message);
  process.send?.(parsed);
}

async function initialise(message: InitMessage): Promise<WorkerState> {
  const url = parseSpikeDatabaseUrl(process.env[SPIKE_DATABASE_VARIABLE]);
  if (!url.ok) throw new Error(describeSpikeDatabaseUrlError(url.error));
  const prisma = createSpikePrismaClient(url.url);
  const ids = await loadRecordIds(prisma);
  send({ type: "ready", records: ids.length });
  return {
    prisma,
    ids,
    strategy: getStrategy(message.strategy),
    leg: message.leg,
    seed: message.seed,
    workerIndex: message.workerIndex,
    policy: {
      maxRetries: message.maxRetries,
      baseDelayMs: 5,
      sleep: defaultSleep,
      random: Math.random,
    },
  };
}

async function runRound(state: WorkerState, message: RoundMessage): Promise<RoundStats> {
  const rng = createRng(deriveSeed(state.seed, state.workerIndex, message.round));
  const failed = emptyFailed();
  const retries = { deadlock: 0, serialization_failure: 0 };
  const latenciesMs: number[] = [];
  let matched = 0;
  let alreadyMatched = 0;
  let recordNotFound = 0;
  let unknownErrorSample: string | null = null;

  for (let attempt = 0; attempt < message.attempts; attempt += 1) {
    const input = { recordIds: pickRecordSet(state.ids, rng), leg: state.leg };
    const started = performance.now();
    const result = await runWithRetry(
      () => runAttempt(state.prisma, state.strategy, input),
      state.policy,
    );
    latenciesMs.push(performance.now() - started);

    for (const kind of result.retries) {
      if (kind === "deadlock" || kind === "serialization_failure") retries[kind] += 1;
    }
    if (result.ok) {
      const outcome = result.value;
      if (outcome.status === "matched") matched += 1;
      else if (outcome.reason === "already_matched") alreadyMatched += 1;
      else recordNotFound += 1;
    } else {
      const kind: AttemptErrorKind = result.kind;
      failed[kind] += 1;
      if (kind === "unknown") unknownErrorSample ??= describeError(result.error);
    }
  }

  return {
    attempts: message.attempts,
    matched,
    alreadyMatched,
    recordNotFound,
    failed,
    retries,
    latenciesMs,
    unknownErrorSample,
  };
}

async function main(): Promise<void> {
  if (!process.send) {
    console.error("This file is started by the harness (src/harness.ts), not directly.");
    process.exit(2);
  }

  let state: WorkerState | null = null;
  let queue: Promise<void> = Promise.resolve();

  const handle = async (raw: unknown): Promise<void> => {
    const parsed = parentMessageSchema.safeParse(raw);
    if (!parsed.success)
      throw new Error("the harness sent a message this worker does not understand");
    const message = parsed.data;
    switch (message.type) {
      case "init":
        state = await initialise(message);
        return;
      case "round": {
        if (!state) throw new Error("a round arrived before init");
        send({ type: "round_done", round: message.round, stats: await runRound(state, message) });
        return;
      }
      case "shutdown":
        await state?.prisma.$disconnect();
        process.disconnect();
        return;
    }
  };

  // One message at a time, in order: a round must finish before the next message is read.
  process.on("message", (raw: unknown) => {
    queue = queue
      .then(() => handle(raw))
      .catch((error: unknown) => {
        send({ type: "fatal", message: describeError(error) });
        process.exitCode = 1;
        process.disconnect();
      });
  });
}

void main();
