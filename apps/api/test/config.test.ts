import { describe, expect, it } from "vitest";
import { describeApiEnvError, parseApiEnv, type ApiEnvError } from "../src/config.js";

const DATABASE_URL = "postgresql://recon_api_login:change-me-api@127.0.0.1:5432/recon";

function errorsOf(env: Record<string, string | undefined>): readonly ApiEnvError[] {
  const result = parseApiEnv(env);
  if (result.ok) throw new Error("expected the environment to be rejected");
  return result.errors;
}

describe("parseApiEnv", () => {
  it("applies the defaults when only DATABASE_URL is set", () => {
    expect(parseApiEnv({ DATABASE_URL })).toEqual({
      ok: true,
      value: { host: "127.0.0.1", port: 4000, logLevel: "info", databaseUrl: DATABASE_URL },
    });
  });

  it("reads every variable", () => {
    const result = parseApiEnv({
      HOST: "0.0.0.0",
      PORT: "8080",
      LOG_LEVEL: "debug",
      DATABASE_URL: `  ${DATABASE_URL}  `,
    });

    expect(result).toEqual({
      ok: true,
      value: { host: "0.0.0.0", port: 8080, logLevel: "debug", databaseUrl: DATABASE_URL },
    });
  });

  it("treats blank optional values as unset", () => {
    const result = parseApiEnv({ HOST: " ", PORT: "", LOG_LEVEL: "  ", DATABASE_URL });

    expect(result.ok && result.value).toMatchObject({ host: "127.0.0.1", port: 4000 });
  });

  it("requires DATABASE_URL", () => {
    expect(errorsOf({})).toEqual([{ kind: "missing", variable: "DATABASE_URL" }]);
    expect(errorsOf({ DATABASE_URL: "   " })).toEqual([
      { kind: "missing", variable: "DATABASE_URL" },
    ]);
  });

  it.each([
    ["not a URL", "not a url"],
    ["wrong scheme", "mysql://u:p@127.0.0.1:3306/recon"],
    ["no host", "postgresql://u:p@/recon"],
    ["no user", "postgresql://127.0.0.1:5432/recon"],
    ["no database", "postgresql://u:p@127.0.0.1:5432"],
  ])("rejects a DATABASE_URL with %s", (_label, url) => {
    const [error] = errorsOf({ DATABASE_URL: url });

    expect(error).toMatchObject({ kind: "invalid", variable: "DATABASE_URL" });
  });

  it.each(["abc", "80.5", "-1", "0", "65536", "1e3"])("rejects PORT=%s", (port) => {
    expect(errorsOf({ DATABASE_URL, PORT: port })).toEqual([
      expect.objectContaining({ kind: "invalid", variable: "PORT" }),
    ]);
  });

  it.each(["1", "65535"])("accepts PORT=%s", (port) => {
    expect(parseApiEnv({ DATABASE_URL, PORT: port }).ok).toBe(true);
  });

  it("rejects an unknown LOG_LEVEL and lists the allowed ones", () => {
    const [error] = errorsOf({ DATABASE_URL, LOG_LEVEL: "loud" });

    expect(error && describeApiEnvError(error)).toContain("info");
  });

  it("reports every problem at once", () => {
    const errors = errorsOf({ PORT: "x", LOG_LEVEL: "loud" });

    expect(errors.map((error) => error.variable).sort()).toEqual([
      "DATABASE_URL",
      "LOG_LEVEL",
      "PORT",
    ]);
  });

  it("never puts a password in an error message", () => {
    const errors = errorsOf({ DATABASE_URL: "mysql://recon_api_login:hunter2@127.0.0.1/recon" });

    for (const error of errors) expect(describeApiEnvError(error)).not.toContain("hunter2");
  });
});
