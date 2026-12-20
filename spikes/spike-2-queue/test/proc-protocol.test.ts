import { describe, expect, it } from "vitest";
import {
  PROC_DATABASE_VARIABLE,
  PROC_POOLS_VARIABLE,
  PROC_QUEUE_VARIABLE,
  describeProcConfigError,
  formatProcEvent,
  parseProcEnv,
  parseProcEvent,
  type ProcConfigError,
  type ProcEvent,
} from "../src/proc-protocol.js";

const url = "postgresql://recon_api_login:secret-pw@127.0.0.1:5432/recon_spike2";
const good = { [PROC_DATABASE_VARIABLE]: url, [PROC_QUEUE_VARIABLE]: "spike2-orders" };

describe("events", () => {
  it("round-trips every event", () => {
    const events: ProcEvent[] = [
      { event: "listening", port: 4321 },
      { event: "ready" },
      { event: "stopped" },
      { event: "error", message: "boom" },
    ];
    for (const event of events) expect(parseProcEvent(formatProcEvent(event))).toEqual(event);
  });

  it("ignores lines that are not events", () => {
    for (const line of ["", "hello", "{", "[]", "null", '{"event":"nope"}', '{"event":"error"}']) {
      expect(parseProcEvent(line)).toBeNull();
    }
  });

  it("rejects a port that is not a real port", () => {
    for (const port of [0, -1, 70000, 1.5, "80", null]) {
      expect(parseProcEvent(JSON.stringify({ event: "listening", port }))).toBeNull();
    }
  });
});

describe("parseProcEnv", () => {
  it("accepts a good config and defaults the pools to 5 and 2", () => {
    expect(parseProcEnv(good)).toEqual({
      ok: true,
      value: { databaseUrl: url, queue: "spike2-orders", prismaPool: 5, bossPool: 2 },
    });
  });

  it("reads explicit pool sizes", () => {
    const result = parseProcEnv({ ...good, [PROC_POOLS_VARIABLE]: "10,3" });
    expect(result.ok && [result.value.prismaPool, result.value.bossPool]).toEqual([10, 3]);
  });

  it("rejects bad pool sizes", () => {
    for (const pools of ["5", "0,2", "5,0", "51,2", "a,b", "5,2,1", "-1,2", "5, 2x"]) {
      const result = parseProcEnv({ ...good, [PROC_POOLS_VARIABLE]: pools });
      expect(result).toEqual({ ok: false, error: { kind: "invalid_pools" } });
    }
  });

  it("rejects a bad queue name", () => {
    for (const queue of [undefined, "", "Spike", "-x", "a b", "x".repeat(64)]) {
      const result = parseProcEnv({ ...good, [PROC_QUEUE_VARIABLE]: queue });
      expect(result).toEqual({ ok: false, error: { kind: "invalid_queue" } });
    }
  });

  it("rejects a database that is not recon_spike2, and a missing URL", () => {
    const other = parseProcEnv({
      ...good,
      [PROC_DATABASE_VARIABLE]: url.replace("recon_spike2", "recon"),
    });
    expect(other.ok).toBe(false);
    expect(parseProcEnv({ [PROC_QUEUE_VARIABLE]: "q" }).ok).toBe(false);
  });

  it("never puts the URL or its password in a message", () => {
    const errors: ProcConfigError[] = [
      { kind: "invalid_queue" },
      { kind: "invalid_pools" },
      { kind: "database_url", error: { kind: "missing" } },
    ];
    for (const error of errors) {
      expect(describeProcConfigError(error)).not.toMatch(/secret|postgresql:\/\//);
    }
  });
});
