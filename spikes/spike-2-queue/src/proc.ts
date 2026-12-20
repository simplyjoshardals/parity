// Spike 2C (T0b.11), scenario 9: starts the API or the worker as a real child process and lets a
// test wait for its events, stop it cleanly, or kill it. The same pattern as src/process.ts
// (node --import tsx, stdout read line by line), with stdin open for the `stop` command.
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import {
  PROC_DATABASE_VARIABLE,
  PROC_POOLS_VARIABLE,
  PROC_QUEUE_VARIABLE,
  STOP_COMMAND,
  parseProcEvent,
  type ProcEvent,
} from "./proc-protocol.js";

export type ProcEntry = "api-process" | "worker-process";

export interface ProcExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

export interface SpikeProc {
  readonly child: ChildProcess;
  readonly exited: Promise<ProcExit>;
  /** Every event seen so far, in order. */
  events: () => readonly ProcEvent[];
  waitForEvent: <Name extends ProcEvent["event"]>(
    name: Name,
    timeoutMs: number,
  ) => Promise<Extract<ProcEvent, { event: Name }>>;
  /** Sends `stop`, waits for a clean exit; falls back to SIGKILL after the timeout. */
  stop: (timeoutMs: number) => Promise<ProcExit>;
  /** SIGKILL: no handler runs. */
  kill: () => Promise<ProcExit>;
}

export interface SpawnProcOptions {
  readonly spikeRoot: string;
  readonly entry: ProcEntry;
  /** The role URL the process logs in with. It is the ONLY database URL the child gets. */
  readonly databaseUrl: string;
  readonly queue: string;
  /** "prisma,boss" pool sizes, e.g. "5,2". */
  readonly pools?: string;
}

/** The child must not inherit a superuser URL: it gets its own role's URL and nothing else. */
function childEnvironment(options: SpawnProcOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("SPIKE_2_")) env[key] = value;
  }
  env[PROC_DATABASE_VARIABLE] = options.databaseUrl;
  env[PROC_QUEUE_VARIABLE] = options.queue;
  if (options.pools !== undefined) env[PROC_POOLS_VARIABLE] = options.pools;
  return env;
}

export function spawnSpikeProc(options: SpawnProcOptions): SpikeProc {
  const child = spawn(process.execPath, ["--import", "tsx", `src/${options.entry}.ts`], {
    cwd: options.spikeRoot,
    env: childEnvironment(options),
    stdio: ["pipe", "pipe", "inherit"],
  });

  const seen: ProcEvent[] = [];
  const listeners = new Set<() => void>();
  let hasExited = false;
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  if (child.stdout) {
    createInterface({ input: child.stdout }).on("line", (line) => {
      const event = parseProcEvent(line);
      if (event) {
        seen.push(event);
        notify();
      }
    });
  }

  const exited = new Promise<ProcExit>((resolve) => {
    child.once("exit", (code, signal) => {
      hasExited = true;
      resolve({ code, signal });
      notify();
    });
  });

  const waitForEvent = <Name extends ProcEvent["event"]>(
    name: Name,
    timeoutMs: number,
  ): Promise<Extract<ProcEvent, { event: Name }>> =>
    new Promise((resolve, reject) => {
      const finish = (): void => {
        clearTimeout(timer);
        listeners.delete(check);
      };
      const check = (): void => {
        const found = seen.find(
          (event): event is Extract<ProcEvent, { event: Name }> => event.event === name,
        );
        if (found) {
          finish();
          resolve(found);
        } else if (hasExited) {
          finish();
          reject(new Error(`the process exited before it sent "${name}"`));
        }
      };
      const timer = setTimeout(() => {
        finish();
        reject(new Error(`no "${name}" event within ${timeoutMs} ms`));
      }, timeoutMs);
      listeners.add(check);
      check();
    });

  const kill = async (): Promise<ProcExit> => {
    if (!hasExited) child.kill("SIGKILL");
    return exited;
  };

  const stop = async (timeoutMs: number): Promise<ProcExit> => {
    if (hasExited) return exited;
    child.stdin?.write(`${STOP_COMMAND}\n`);
    const timeout = new Promise<"timeout">((resolve) =>
      setTimeout(() => resolve("timeout"), timeoutMs),
    );
    const outcome = await Promise.race([exited, timeout]);
    return outcome === "timeout" ? kill() : outcome;
  };

  return { child, exited, events: () => seen, waitForEvent, stop, kill };
}
