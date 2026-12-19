import { describe, expect, it } from "vitest";
import {
  CRASH_AT_VARIABLE,
  CRASH_QUEUE_VARIABLE,
  describeCrashWorkerConfigError,
  formatWorkerEvent,
  parseCrashWorkerEnv,
  parseWorkerEvent,
  type WorkerEvent,
} from "../src/worker-protocol.js";

const URL_OK = "postgresql://postgres:change-me@127.0.0.1:5432/recon_spike2";
const GOOD = {
  SPIKE_2_DATABASE_URL: URL_OK,
  [CRASH_QUEUE_VARIABLE]: "spike2b-crash",
  [CRASH_AT_VARIABLE]: "partial_write",
};

describe("parseCrashWorkerEnv", () => {
  it("accepts a spike database URL, a queue name and a crash point", () => {
    expect(parseCrashWorkerEnv(GOOD)).toEqual({
      ok: true,
      value: { databaseUrl: URL_OK, queue: "spike2b-crash", crashAt: "partial_write" },
    });
    const after = parseCrashWorkerEnv({ ...GOOD, [CRASH_AT_VARIABLE]: "after_effect" });
    expect(after).toMatchObject({ ok: true, value: { crashAt: "after_effect" } });
  });

  it.each([undefined, "", "  "])("reports the crash point %j as missing", (crashAt) => {
    expect(parseCrashWorkerEnv({ ...GOOD, [CRASH_AT_VARIABLE]: crashAt })).toEqual({
      ok: false,
      error: { kind: "missing_crash_point" },
    });
  });

  it.each(["never", "partial-write", "AFTER_EFFECT"])("refuses the crash point %j", (crashAt) => {
    expect(parseCrashWorkerEnv({ ...GOOD, [CRASH_AT_VARIABLE]: crashAt })).toEqual({
      ok: false,
      error: { kind: "invalid_crash_point" },
    });
  });

  it("refuses a database that is not recon_spike2", () => {
    const env = { ...GOOD, SPIKE_2_DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/recon" };
    expect(parseCrashWorkerEnv(env)).toMatchObject({ ok: false, error: { kind: "database_url" } });
  });

  it("refuses a missing database URL", () => {
    expect(
      parseCrashWorkerEnv({ [CRASH_QUEUE_VARIABLE]: "q", [CRASH_AT_VARIABLE]: "partial_write" }),
    ).toMatchObject({
      ok: false,
      error: { kind: "database_url" },
    });
  });

  it.each([undefined, "", "  "])("reports the queue %j as missing", (queue) => {
    const env = { ...GOOD, [CRASH_QUEUE_VARIABLE]: queue };
    expect(parseCrashWorkerEnv(env)).toEqual({ ok: false, error: { kind: "missing_queue" } });
  });

  it.each(["has space", "semi;colon", "-leading-dash", "a/b", "x".repeat(64)])(
    "refuses the queue name %j",
    (queue) => {
      const env = { ...GOOD, [CRASH_QUEUE_VARIABLE]: queue };
      expect(parseCrashWorkerEnv(env)).toMatchObject({
        ok: false,
        error: { kind: "invalid_queue" },
      });
    },
  );

  it("never puts the database URL or its password in an error message", () => {
    const secret = "hunter2-do-not-leak";
    const result = parseCrashWorkerEnv({
      SPIKE_2_DATABASE_URL: `postgresql://u:${secret}@127.0.0.1:5432/recon`,
      [CRASH_QUEUE_VARIABLE]: "q",
      [CRASH_AT_VARIABLE]: "partial_write",
    });
    if (result.ok) throw new Error("expected a refusal");
    expect(
      JSON.stringify(result.error) + describeCrashWorkerConfigError(result.error),
    ).not.toContain(secret);
  });
});

describe("worker events", () => {
  const events: WorkerEvent[] = [
    { event: "started" },
    { event: "partial-written", ref: "order-1", jobId: "3b1f0c52-9d8e-4a77-b0a2-6f5d4c3b2a10" },
    { event: "effect-written", ref: "order-1", jobId: "3b1f0c52-9d8e-4a77-b0a2-6f5d4c3b2a10" },
  ];

  it.each(events)("round-trips %j", (event) => {
    expect(parseWorkerEvent(formatWorkerEvent(event))).toEqual(event);
  });

  it.each([
    "",
    "plain log line",
    "{not json",
    "null",
    "42",
    '{"event":"unknown"}',
    '{"event":"partial-written","ref":"x"}',
    '{"event":"partial-written","ref":1,"jobId":"j"}',
    '{"event":"effect-written","jobId":"j"}',
    '{"ref":"x","jobId":"j"}',
  ])("ignores the line %j", (line) => {
    expect(parseWorkerEvent(line)).toBeNull();
  });
});
