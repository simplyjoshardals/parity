import { describe, expect, it } from "vitest";
import {
  SPIKE_DATABASE_NAME,
  describeSpikeDatabaseUrlError,
  parseSpikeDatabaseUrl,
} from "../src/env.js";

const URL_OK = "postgresql://postgres:s3cret-pw@127.0.0.1:5432/recon_spike1";

describe("parseSpikeDatabaseUrl", () => {
  it("accepts a URL for the spike database", () => {
    expect(parseSpikeDatabaseUrl(URL_OK)).toEqual({ ok: true, url: URL_OK });
  });

  it("accepts the postgres:// scheme and trims spaces", () => {
    const result = parseSpikeDatabaseUrl(`  postgres://u:p@h:5432/${SPIKE_DATABASE_NAME}  `);
    expect(result.ok).toBe(true);
  });

  it.each([undefined, "", "   "])("reports %j as missing", (raw) => {
    expect(parseSpikeDatabaseUrl(raw)).toEqual({ ok: false, error: { kind: "missing" } });
  });

  it("rejects text that is not a URL", () => {
    expect(parseSpikeDatabaseUrl("not a url")).toMatchObject({
      ok: false,
      error: { kind: "invalid_url" },
    });
  });

  it("rejects another scheme", () => {
    expect(parseSpikeDatabaseUrl("mysql://u:p@h/recon_spike1")).toMatchObject({
      ok: false,
      error: { kind: "invalid_url" },
    });
  });

  it("rejects any database but recon_spike1, the dev database first of all", () => {
    expect(parseSpikeDatabaseUrl("postgresql://u:p@h:5432/recon")).toEqual({
      ok: false,
      error: { kind: "wrong_database", found: "recon" },
    });
    expect(parseSpikeDatabaseUrl("postgresql://u:p@h:5432/recon_spike3")).toMatchObject({
      ok: false,
      error: { kind: "wrong_database" },
    });
  });

  it("rejects a database name with broken percent-encoding", () => {
    expect(parseSpikeDatabaseUrl("postgresql://u:p@h:5432/recon%E0%A4%A")).toMatchObject({
      ok: false,
      error: { kind: "invalid_url" },
    });
  });

  it("never puts the password in an error message", () => {
    for (const raw of [
      URL_OK.replace("recon_spike1", "recon"),
      "postgresql://u:s3cret-pw@h:5432",
    ]) {
      const result = parseSpikeDatabaseUrl(raw);
      if (result.ok) throw new Error("expected a refusal");
      expect(describeSpikeDatabaseUrlError(result.error)).not.toContain("s3cret-pw");
      expect(JSON.stringify(result)).not.toContain("s3cret-pw");
    }
  });
});
