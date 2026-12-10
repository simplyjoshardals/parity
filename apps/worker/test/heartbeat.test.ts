import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHeartbeatLoop, HEARTBEAT_INTERVAL_MS } from "../src/heartbeat.js";

// Fake timers: no waiting, and "10 seconds later" is one line. The beat is a stub, so nothing here
// touches a database. The real write is tested in packages/db (worker-heartbeat.db.test.ts).

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** A beat the test finishes by hand, to hold one in flight. */
function controllableBeat() {
  const pending: Array<{ resolve: () => void; reject: (error: unknown) => void }> = [];
  const beat = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
  );
  return { beat, pending };
}

describe("createHeartbeatLoop", () => {
  it("beats once right away and resolves start() when that beat has worked", async () => {
    const beat = vi.fn(async () => undefined);
    const loop = createHeartbeatLoop({ beat, onError: vi.fn() });

    await loop.start();

    expect(beat).toHaveBeenCalledTimes(1);
    await loop.stop();
  });

  it("then beats every 10 seconds", async () => {
    const beat = vi.fn(async () => undefined);
    const loop = createHeartbeatLoop({ beat, onError: vi.fn() });
    await loop.start();

    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS - 1);
    expect(beat).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(beat).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 3);
    expect(beat).toHaveBeenCalledTimes(5);

    await loop.stop();
  });

  it("uses a different interval when given one", async () => {
    const beat = vi.fn(async () => undefined);
    const loop = createHeartbeatLoop({ beat, onError: vi.fn(), intervalMs: 250 });
    await loop.start();

    await vi.advanceTimersByTimeAsync(1000);

    expect(beat).toHaveBeenCalledTimes(5);
    await loop.stop();
  });

  it("never starts a beat while the previous one is still running", async () => {
    const { beat, pending } = controllableBeat();
    const loop = createHeartbeatLoop({ beat, onError: vi.fn() });
    const started = loop.start();
    pending[0]?.resolve();
    await started;

    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(beat).toHaveBeenCalledTimes(2); // the second beat is now stuck

    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 6);
    expect(beat).toHaveBeenCalledTimes(2); // still stuck: nothing piled up behind it

    pending[1]?.resolve();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(beat).toHaveBeenCalledTimes(3); // the third waits for the stuck one, then starts

    const stopping = loop.stop(); // the third is now in flight, so stop() waits for it
    pending[2]?.resolve();
    await stopping;
  });

  it("rejects start() with the first beat's error and schedules nothing", async () => {
    const failure = new Error("password authentication failed");
    const beat = vi.fn(async () => {
      throw failure;
    });
    const onError = vi.fn();
    const loop = createHeartbeatLoop({ beat, onError });

    await expect(loop.start()).rejects.toBe(failure);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 5);

    expect(beat).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled(); // the caller handles the first failure
  });

  it("keeps beating after a later failure, reporting the count, and says when it recovers", async () => {
    const outcomes = [undefined, new Error("down"), new Error("still down"), undefined, undefined];
    const beat = vi.fn(async () => {
      const outcome = outcomes.shift();
      if (outcome) throw outcome;
    });
    const onError = vi.fn();
    const onRecovered = vi.fn();
    const loop = createHeartbeatLoop({ beat, onError, onRecovered });
    await loop.start();

    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(onError).toHaveBeenLastCalledWith(expect.objectContaining({ message: "down" }), 1);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(onError).toHaveBeenLastCalledWith(expect.objectContaining({ message: "still down" }), 2);
    expect(onRecovered).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(onRecovered).toHaveBeenCalledExactlyOnceWith(2);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(onRecovered).toHaveBeenCalledTimes(1);
    expect(beat).toHaveBeenCalledTimes(5);

    await loop.stop();
  });

  it("stop() prevents any further beat", async () => {
    const beat = vi.fn(async () => undefined);
    const loop = createHeartbeatLoop({ beat, onError: vi.fn() });
    await loop.start();

    await loop.stop();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 5);

    expect(beat).toHaveBeenCalledTimes(1);
  });

  it("stop() waits for a beat that is in flight, and schedules nothing after it", async () => {
    const { beat, pending } = controllableBeat();
    const loop = createHeartbeatLoop({ beat, onError: vi.fn() });
    const started = loop.start();
    pending[0]?.resolve();
    await started;
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS); // beat 2 is in flight

    let stopped = false;
    const stopping = loop.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(stopped).toBe(false);

    pending[1]?.resolve();
    await stopping;
    expect(stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 5);
    expect(beat).toHaveBeenCalledTimes(2);
  });

  it("stop() during the first beat waits for it and never schedules a second", async () => {
    const { beat, pending } = controllableBeat();
    const loop = createHeartbeatLoop({ beat, onError: vi.fn() });
    const started = loop.start();

    const stopping = loop.stop();
    pending[0]?.resolve();
    await Promise.all([started, stopping]);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 5);

    expect(beat).toHaveBeenCalledTimes(1);
  });

  it("stop() is safe to call twice, and before start()", async () => {
    const loop = createHeartbeatLoop({ beat: vi.fn(async () => undefined), onError: vi.fn() });

    await loop.stop();
    await loop.stop();
  });

  it("start() cannot be called twice", async () => {
    const loop = createHeartbeatLoop({ beat: vi.fn(async () => undefined), onError: vi.fn() });
    await loop.start();

    await expect(loop.start()).rejects.toThrow("already started");
    await loop.stop();
  });
});
