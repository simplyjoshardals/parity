// The Spike 1 harness (T0b.7): runs a locking strategy with N worker PROCESSES against one Postgres
// and audits the result. Usage and options: `pnpm --filter @parity/spike-1 spike:run --help`.
//
// How a run goes, per worker count: start N workers once, then repeat "reset the match tables, let
// the workers share one round of attempts, audit". Rounds exist because every successful match
// uses its records up: without resets a 1,000-record pool is spent after ~400 matches and the rest
// of the attempts would be cheap rejections with no contention left to test.
import { fork, type ChildProcess } from "node:child_process";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  USAGE,
  parseHarnessArgs,
  planRounds,
  splitAcrossWorkers,
  type HarnessConfig,
} from "./args.js";
import { auditRound } from "./audit.js";
import { createSpikePrismaClient, type PrismaClient } from "./db.js";
import {
  SPIKE_DATABASE_VARIABLE,
  describeSpikeDatabaseUrlError,
  parseSpikeDatabaseUrl,
} from "./env.js";
import { describeError } from "./errors.js";
import { childMessageSchema, type ChildMessage, type ParentMessage } from "./messages.js";
import { formatMarkdownTable, formatTable, judge } from "./report.js";
import { prepareDatabase, resetMatches } from "./setup.js";
import { summarizeRun, type RoundResult, type RunSummary } from "./stats.js";
import { getStrategy } from "./strategies/index.js";

const WORKER_PATH = fileURLToPath(new URL("./worker.ts", import.meta.url));
/** A round that takes longer than this is stuck (a deadlock costs about 1 s, a round about 1 to 10). */
const ROUND_TIMEOUT_MS = 5 * 60_000;
const START_TIMEOUT_MS = 60_000;

const log = (text: string): void => {
  process.stderr.write(`${text}\n`);
};

type WorkerHandle = {
  readonly send: (message: ParentMessage) => void;
  readonly expect: <T extends ChildMessage["type"]>(
    type: T,
    timeoutMs: number,
  ) => Promise<Extract<ChildMessage, { type: T }>>;
  readonly stop: () => Promise<void>;
  readonly kill: () => void;
};

function startWorker(index: number): WorkerHandle {
  // fork() passes this process' execArgv on, so a harness started through tsx starts tsx workers.
  const child: ChildProcess = fork(WORKER_PATH, [], {
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const inbox: ChildMessage[] = [];
  let failure: Error | null = null;
  let wake: (() => void) | null = null;
  const notify = (): void => {
    wake?.();
    wake = null;
  };

  child.on("message", (raw: unknown) => {
    const parsed = childMessageSchema.safeParse(raw);
    if (parsed.success) inbox.push(parsed.data);
    else failure ??= new Error(`worker ${index} sent a message the harness does not understand`);
    notify();
  });
  child.on("error", (error) => {
    failure ??= error;
    notify();
  });
  child.on("exit", (code) => {
    if (code !== 0 && code !== null)
      failure ??= new Error(`worker ${index} exited with code ${code}`);
    notify();
  });

  const next = async (timeoutMs: number): Promise<ChildMessage> => {
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      const message = inbox.shift();
      if (message) return message;
      if (failure) throw failure;
      const left = deadline - performance.now();
      if (left <= 0) throw new Error(`worker ${index} did not answer within ${timeoutMs / 1000} s`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  };

  return {
    send: (message) => child.send(message),
    expect: async <T extends ChildMessage["type"]>(type: T, timeoutMs: number) => {
      const message = await next(timeoutMs);
      if (message.type === "fatal") throw new Error(`worker ${index}: ${message.message}`);
      if (message.type !== type)
        throw new Error(`worker ${index} sent "${message.type}", expected "${type}"`);
      return message as Extract<ChildMessage, { type: T }>;
    },
    stop: async () => {
      if (child.exitCode !== null || !child.connected) return;
      child.send({ type: "shutdown" } satisfies ParentMessage);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill();
          resolve();
        }, 10_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
    kill: () => {
      child.kill();
    },
  };
}

async function runWorkerCount(
  prisma: PrismaClient,
  config: HarnessConfig,
  workerCount: number,
): Promise<RunSummary> {
  const workers = Array.from({ length: workerCount }, (_, index) => startWorker(index));
  const rounds: RoundResult[] = [];
  try {
    workers.forEach((worker, index) =>
      worker.send({
        type: "init",
        workerIndex: index,
        strategy: config.strategy,
        leg: config.leg,
        seed: config.seed,
        maxRetries: config.maxRetries,
      }),
    );
    await Promise.all(workers.map((worker) => worker.expect("ready", START_TIMEOUT_MS)));

    const plan = planRounds(config.attempts, config.roundSize);
    for (const [round, roundAttempts] of plan.entries()) {
      await resetMatches(prisma);
      const split = splitAcrossWorkers(roundAttempts, workerCount);
      const started = performance.now();
      workers.forEach((worker, index) =>
        worker.send({ type: "round", round, attempts: split[index] ?? 0 }),
      );
      const done = await Promise.all(
        workers.map((worker) => worker.expect("round_done", ROUND_TIMEOUT_MS)),
      );
      const elapsedMs = performance.now() - started;
      rounds.push({
        workers: done.map((message) => message.stats),
        audit: await auditRound(prisma),
        elapsedMs,
      });
      if ((round + 1) % 5 === 0 || round + 1 === plan.length) {
        log(`  ${workerCount} workers: round ${round + 1} of ${plan.length}`);
      }
    }
    await Promise.all(workers.map((worker) => worker.stop()));
  } catch (error) {
    for (const worker of workers) worker.kill();
    throw error;
  }
  return summarizeRun({
    strategy: config.strategy,
    workers: workerCount,
    indexOn: config.indexOn,
    rounds,
  });
}

/** Exit codes: 0 pass, 1 the run found a problem, 2 bad arguments or environment. */
async function main(): Promise<number> {
  const parsed = parseHarnessArgs(process.argv.slice(2));
  if (parsed.kind === "help") {
    process.stdout.write(USAGE);
    return 0;
  }
  if (parsed.kind === "error") {
    log(parsed.errors.join("\n"));
    log(`\n${USAGE}`);
    return 2;
  }
  const config = parsed.config;

  const url = parseSpikeDatabaseUrl(process.env[SPIKE_DATABASE_VARIABLE]);
  if (!url.ok) {
    log(describeSpikeDatabaseUrlError(url.error));
    log("Copy the SPIKE_1_DATABASE_URL line from .env.example into .env (docs/SETUP.md, Spike 1).");
    return 2;
  }

  const strategy = getStrategy(config.strategy);
  log(
    `strategy ${strategy.name} (${strategy.kind}), index ${config.indexOn ? "on" : "off"}, ` +
      `pool ${config.pool}, leg ${config.leg}, seed ${config.seed}, ` +
      `${config.attempts} attempts per worker count in rounds of ${config.roundSize}`,
  );

  const prisma = createSpikePrismaClient(url.url);
  const summaries: RunSummary[] = [];
  try {
    await prepareDatabase(prisma, { pool: config.pool, indexOn: config.indexOn });
    for (const workerCount of config.workerCounts) {
      summaries.push(await runWorkerCount(prisma, config, workerCount));
    }
  } catch (error) {
    log(`The run stopped: ${describeError(error)}`);
    return 1;
  } finally {
    await prisma.$disconnect();
  }

  const verdict = judge(strategy, summaries);
  if (config.json) {
    process.stdout.write(`${JSON.stringify({ config, summaries, verdict }, null, 2)}\n`);
  } else {
    process.stdout.write(`${(config.markdown ? formatMarkdownTable : formatTable)(summaries)}\n`);
    if (strategy.kind === "control") {
      log(
        "Control strategy: double matches, deadlocks and errors above are what it is there to show.",
      );
    }
    if (strategy.expectedFailures.length > 0) {
      log(
        `Expected for this strategy, counted but not a failure: ${strategy.expectedFailures.join(", ")}.`,
      );
    }
    log(verdict.pass ? "PASS" : `FAIL\n- ${verdict.problems.join("\n- ")}`);
  }
  return verdict.pass ? 0 : 1;
}

process.exitCode = await main();
