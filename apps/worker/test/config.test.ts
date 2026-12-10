import { describe, expect, it } from "vitest";
import { describeWorkerEnvError, parseWorkerEnv } from "../src/config.js";
import { makeWorkerId } from "../src/identity.js";

const URL_OK = "postgresql://recon_worker_login:change-me-worker@127.0.0.1:5432/recon";

describe("parseWorkerEnv", () => {
  it("accepts the database URL and defaults the log level to info", () => {
    const result = parseWorkerEnv({ WORKER_DATABASE_URL: URL_OK });

    expect(result).toEqual({ ok: true, value: { logLevel: "info", databaseUrl: URL_OK } });
  });

  it("accepts a postgres:// URL and an explicit log level, and trims spaces", () => {
    const url = "postgres://recon_worker_login:pw@db.internal/recon";
    const result = parseWorkerEnv({ WORKER_DATABASE_URL: `  ${url}  `, LOG_LEVEL: " debug " });

    expect(result).toEqual({ ok: true, value: { logLevel: "debug", databaseUrl: url } });
  });

  it("reports a missing URL, blank included, as missing", () => {
    for (const env of [{}, { WORKER_DATABASE_URL: "" }, { WORKER_DATABASE_URL: "   " }]) {
      expect(parseWorkerEnv(env)).toEqual({
        ok: false,
        errors: [{ kind: "missing", variable: "WORKER_DATABASE_URL" }],
      });
    }
  });

  it("does not fall back to the API's DATABASE_URL", () => {
    const result = parseWorkerEnv({ DATABASE_URL: URL_OK });

    expect(result).toEqual({
      ok: false,
      errors: [{ kind: "missing", variable: "WORKER_DATABASE_URL" }],
    });
  });

  it.each([
    ["not a url", "not a valid URL"],
    ["mysql://u:p@host/db", "must start with postgresql:// (or postgres://)"],
    ["postgresql://:pw@host/db", "must include a user name"],
    ["postgresql://user:pw@/db", "not a valid URL"],
    ["postgresql://user:pw@host", "must name a database"],
    ["postgresql://user:pw@host/", "must name a database"],
  ])("refuses %s", (value, reason) => {
    const result = parseWorkerEnv({ WORKER_DATABASE_URL: value });

    expect(result).toEqual({
      ok: false,
      errors: [{ kind: "invalid", variable: "WORKER_DATABASE_URL", reason }],
    });
  });

  it("refuses an unknown log level", () => {
    const result = parseWorkerEnv({ WORKER_DATABASE_URL: URL_OK, LOG_LEVEL: "loud" });

    expect(result).toEqual({
      ok: false,
      errors: [
        {
          kind: "invalid",
          variable: "LOG_LEVEL",
          reason: "must be one of fatal, error, warn, info, debug, trace, silent",
        },
      ],
    });
  });

  it("reports every problem at once", () => {
    const result = parseWorkerEnv({ LOG_LEVEL: "loud" });

    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.errors.map((error) => error.variable)).toEqual([
        "LOG_LEVEL",
        "WORKER_DATABASE_URL",
      ]);
  });

  it("never puts the password in an error message", () => {
    const result = parseWorkerEnv({ WORKER_DATABASE_URL: "mysql://u:hunter2@host/db" });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      const text = result.errors.map(describeWorkerEnvError).join("\n");
      expect(text).not.toContain("hunter2");
    }
  });
});

describe("describeWorkerEnvError", () => {
  it("tells you where to fix a missing variable", () => {
    expect(describeWorkerEnvError({ kind: "missing", variable: "WORKER_DATABASE_URL" })).toBe(
      "WORKER_DATABASE_URL is not set. Copy .env.example to .env and keep the WORKER_DATABASE_URL line.",
    );
  });
});

describe("makeWorkerId", () => {
  it("joins the host name and the suffix", () => {
    expect(makeWorkerId("box-7", "a1b2c3d4")).toBe("box-7-a1b2c3d4");
  });

  it("never produces a blank id (the database refuses one)", () => {
    expect(makeWorkerId("   ", "a1b2c3d4")).toBe("worker-a1b2c3d4");
    expect(makeWorkerId("", "a1b2c3d4").trim()).not.toBe("");
  });

  it("differs when the suffix differs, so a restart gets a new row", () => {
    expect(makeWorkerId("box", "aaaaaaaa")).not.toBe(makeWorkerId("box", "bbbbbbbb"));
  });
});
