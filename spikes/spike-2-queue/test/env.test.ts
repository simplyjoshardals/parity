import { describe, expect, it } from "vitest";
import {
  SPIKE_DATABASE_NAME,
  SPIKE_DATABASE_VARIABLE,
  describeSpikeDatabaseUrlError,
  parseSpikeDatabaseUrl,
} from "../src/env.js";

const GOOD = `postgresql://postgres:change-me-superuser@127.0.0.1:5432/${SPIKE_DATABASE_NAME}`;

describe("parseSpikeDatabaseUrl", () => {
  it("accepts a postgresql URL for the spike database and returns it trimmed", () => {
    expect(parseSpikeDatabaseUrl(`  ${GOOD}  `)).toEqual({ ok: true, url: GOOD });
  });

  it("accepts the postgres:// scheme and a percent-encoded database name", () => {
    expect(parseSpikeDatabaseUrl(GOOD.replace("postgresql:", "postgres:")).ok).toBe(true);
    expect(parseSpikeDatabaseUrl(GOOD.replace("recon_spike2", "recon%5Fspike2")).ok).toBe(true);
  });

  it.each([undefined, "", "   "])("reports %j as missing", (raw) => {
    expect(parseSpikeDatabaseUrl(raw)).toEqual({ ok: false, error: { kind: "missing" } });
  });

  it("refuses a value that is not a URL", () => {
    const result = parseSpikeDatabaseUrl("not a url");
    expect(result).toMatchObject({ ok: false, error: { kind: "invalid_url" } });
  });

  it("refuses another scheme", () => {
    const result = parseSpikeDatabaseUrl("mysql://u:p@127.0.0.1:3306/recon_spike2");
    expect(result).toMatchObject({ ok: false, error: { kind: "invalid_url" } });
  });

  it("refuses a malformed percent escape in the database name", () => {
    const result = parseSpikeDatabaseUrl("postgresql://u:p@127.0.0.1:5432/%E0%A4%A");
    expect(result).toMatchObject({ ok: false, error: { kind: "invalid_url" } });
  });

  it.each(["recon", "recon_spike1", "recon_spike2_copy", "postgres", ""])(
    "refuses the database %j, which is not the throwaway one",
    (database) => {
      const result = parseSpikeDatabaseUrl(`postgresql://u:p@127.0.0.1:5432/${database}`);
      expect(result).toEqual({ ok: false, error: { kind: "wrong_database", found: database } });
    },
  );

  it("never puts the URL or its password in an error message", () => {
    const secret = "hunter2-do-not-leak";
    for (const raw of [
      `postgresql://u:${secret}@127.0.0.1:5432/recon`,
      `mysql://u:${secret}@127.0.0.1:3306/x`,
    ]) {
      const result = parseSpikeDatabaseUrl(raw);
      if (result.ok) throw new Error("expected a refusal");
      const text = JSON.stringify(result.error) + describeSpikeDatabaseUrlError(result.error);
      expect(text).not.toContain(secret);
    }
  });

  it("names the variable in every message", () => {
    for (const raw of [undefined, "nope", "postgresql://u:p@h:5432/recon"]) {
      const result = parseSpikeDatabaseUrl(raw);
      if (result.ok) throw new Error("expected a refusal");
      expect(describeSpikeDatabaseUrlError(result.error)).toContain(SPIKE_DATABASE_VARIABLE);
    }
  });
});
