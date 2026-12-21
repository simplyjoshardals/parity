// Spike 2B (T0b.10): starts the child worker (src/crash-worker.ts) as a REAL operating-system
// process, so a test can send it a real SIGKILL. The same pattern as apps/worker/test/shutdown.db.test.ts:
// node --import tsx, stdout read line by line.
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { SPIKE_DATABASE_VARIABLE } from "./env.js";
import {
  CRASH_AT_VARIABLE,
  CRASH_QUEUE_VARIABLE,
  parseWorkerEvent,
  type CrashPoint,
  type WorkerEvent,
} from "./worker-protocol.js";

export interface ExitInfo {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

export interface CrashWorkerProcess {
  readonly child: ChildProcess;
  readonly exited: Promise<ExitInfo>;
  /** Resolves with the first event of that name. Rejects on timeout, or if the child exits first. */
  waitForEvent: <Name extends WorkerEvent["event"]>(
    name: Name,
    timeoutMs: number,
  ) => Promise<Extract<WorkerEvent, { event: Name }>>;
  /** Sends SIGKILL (no handler can run) and resolves when the process is gone. */
  kill: () => Promise<ExitInfo>;
}

export interface SpawnOptions {
  /** The spike's folder: the child runs `src/crash-worker.ts` from there. */
  readonly spikeRoot: string;
  readonly databaseUrl: string;
  readonly queue: string;
  readonly crashAt: CrashPoint;
  /** The child script, relative to `spikeRoot`. Defaults to the pg-boss worker (T0b.10). */
  readonly script?: string;
}

export function spawnCrashWorker(options: SpawnOptions): CrashWorkerProcess {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", options.script ?? "src/crash-worker.ts"],
    {
      cwd: options.spikeRoot,
      env: {
        ...process.env,
        [SPIKE_DATABASE_VARIABLE]: options.databaseUrl,
        [CRASH_QUEUE_VARIABLE]: options.queue,
        [CRASH_AT_VARIABLE]: options.crashAt,
      },
      stdio: ["ignore", "pipe", "inherit"],
    },
  );

  const events: WorkerEvent[] = [];
  const listeners = new Set<() => void>();
  let hasExited = false;
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  if (child.stdout) {
    createInterface({ input: child.stdout }).on("line", (line) => {
      const event = parseWorkerEvent(line);
      if (event) {
        events.push(event);
        notify();
      }
    });
  }

  const exited = new Promise<ExitInfo>((resolve) => {
    child.once("exit", (code, signal) => {
      hasExited = true;
      resolve({ code, signal });
      notify();
    });
  });

  return {
    child,
    exited,
    waitForEvent: <Name extends WorkerEvent["event"]>(name: Name, timeoutMs: number) =>
      new Promise<Extract<WorkerEvent, { event: Name }>>((resolve, reject) => {
        const finish = (): void => {
          clearTimeout(timer);
          listeners.delete(check);
        };
        const check = (): void => {
          const found = events.find(
            (event): event is Extract<WorkerEvent, { event: Name }> => event.event === name,
          );
          if (found) {
            finish();
            resolve(found);
          } else if (hasExited) {
            finish();
            reject(new Error(`the child exited before it reported "${name}"`));
          }
        };
        const timer = setTimeout(() => {
          finish();
          reject(new Error(`the child did not report "${name}" within ${String(timeoutMs)} ms`));
        }, timeoutMs);
        listeners.add(check);
        check();
      }),
    kill: () => {
      if (!hasExited) child.kill("SIGKILL");
      return exited;
    },
  };
}
