import { describe, expect, it } from "vitest";
import { describeSpikeDatabaseUrlError, parseSpikeDatabaseUrl } from "../src/env.js";

const GOOD = "postgresql://postgres:s3cret%23pw@127.0.0.1:5432/recon_spike3";

describe("parseSpikeDatabaseUrl", () => {
  it("accepts a postgres URL for recon_spike3", () => {
    expect(parseSpikeDatabaseUrl(GOOD)).toEqual({ ok: true, url: GOOD });
    expect(parseSpikeDatabaseUrl(`  ${GOOD}  `)).toEqual({ ok: true, url: GOOD });
    expect(parseSpikeDatabaseUrl(GOOD.replace("postgresql:", "postgres:")).ok).toBe(true);
  });

  it("reports a missing or blank value", () => {
    expect(parseSpikeDatabaseUrl(undefined)).toEqual({ ok: false, error: { kind: "missing" } });
    expect(parseSpikeDatabaseUrl("   ")).toEqual({ ok: false, error: { kind: "missing" } });
  });

  it("refuses any other database, so the tests can never drop the dev tables", () => {
    for (const name of ["recon", "recon_suite", "recon_spike3_copy", "postgres", ""]) {
      const result = parseSpikeDatabaseUrl(`postgresql://postgres:pw@127.0.0.1:5432/${name}`);
      expect(result).toEqual({ ok: false, error: { kind: "wrong_database", found: name } });
    }
  });

  it("refuses a URL that is not a postgres URL", () => {
    for (const raw of [
      "not a url",
      "mysql://u:p@h/recon_spike3",
      "http://localhost/recon_spike3",
    ]) {
      const result = parseSpikeDatabaseUrl(raw);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe("invalid_url");
    }
  });

  it("refuses a database name with bad percent-encoding", () => {
    const result = parseSpikeDatabaseUrl("postgresql://u:p@h:5432/recon_spike3%E0%A4%A");
    expect(result).toEqual({
      ok: false,
      error: { kind: "invalid_url", reason: "the database name is not valid" },
    });
  });

  it("never puts the password in an error or a message", () => {
    const attempts = [
      "postgresql://postgres:hunter2pw@127.0.0.1:5432/recon",
      "mysql://postgres:hunter2pw@127.0.0.1:5432/recon_spike3",
      "hunter2pw",
    ];
    for (const raw of attempts) {
      const result = parseSpikeDatabaseUrl(raw);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(JSON.stringify(result)).not.toContain("hunter2pw");
        expect(describeSpikeDatabaseUrlError(result.error)).not.toContain("hunter2pw");
      }
    }
  });
});
