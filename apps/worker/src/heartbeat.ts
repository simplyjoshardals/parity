// The heartbeat timing, kept apart from the database and the process so it can be tested with fake
// timers: it is handed a `beat` function and knows nothing about Postgres.

/** The contract says the worker writes about every 10 seconds, and is "down" after 30 without one. */
export const HEARTBEAT_INTERVAL_MS = 10_000;

export type HeartbeatLoopOptions = {
  /** Writes one heartbeat. A rejection is a failed beat. */
  readonly beat: () => Promise<void>;
  /** Called after a beat fails once the loop is running, with the number of failures in a row. */
  readonly onError: (error: unknown, consecutiveFailures: number) => void;
  /** Called when a beat works again after one or more failures. */
  readonly onRecovered?: (previousFailures: number) => void;
  readonly intervalMs?: number;
};

export type HeartbeatLoop = {
  /**
   * Runs the first beat now and resolves when it has worked, then keeps beating. If the first beat
   * fails this rejects with its error and nothing is scheduled: a worker that cannot reach the
   * database at all should exit, not retry silently. Can be called once.
   */
  start(): Promise<void>;
  /** Stops scheduling and resolves once a beat that is in flight has finished. Safe to repeat. */
  stop(): Promise<void>;
};

export function createHeartbeatLoop(options: HeartbeatLoopOptions): HeartbeatLoop {
  const intervalMs = options.intervalMs ?? HEARTBEAT_INTERVAL_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  let started = false;
  let stopped = false;
  let failures = 0;

  // The next beat is scheduled only after the previous one ends (not setInterval), so a slow
  // database can never pile up overlapping writes.
  function schedule(): void {
    if (stopped) return;
    timer = setTimeout(() => void tick(), intervalMs);
  }

  async function runBeat(): Promise<void> {
    try {
      await options.beat();
      if (failures > 0) {
        const previous = failures;
        failures = 0;
        options.onRecovered?.(previous);
      }
    } catch (error) {
      failures += 1;
      options.onError(error, failures);
    }
  }

  async function tick(): Promise<void> {
    timer = undefined;
    inFlight = runBeat();
    await inFlight;
    inFlight = undefined;
    schedule();
  }

  return {
    async start() {
      if (started) throw new Error("the heartbeat loop was already started");
      started = true;
      const first = options.beat();
      inFlight = first.then(
        () => undefined,
        () => undefined,
      );
      try {
        await first;
      } finally {
        inFlight = undefined;
      }
      schedule();
    },

    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      await inFlight;
    },
  };
}
