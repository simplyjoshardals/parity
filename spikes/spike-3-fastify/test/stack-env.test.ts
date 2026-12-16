import { describe, expect, it } from "vitest";
import { SECRET_MIN_LENGTH } from "../src/auth.js";
import {
  DEFAULT_API_HOST,
  DEFAULT_API_PORT,
  DEFAULT_PUBLIC_ORIGIN,
  describeStackEnvError,
  parseStackEnv,
  parseStackUrl,
  type StackEnvError,
} from "../src/stack-env.js";

const SECRET = "s".repeat(SECRET_MIN_LENGTH);
const DATABASE_URL = "postgresql://postgres:pa55word-do-not-print@127.0.0.1:5432/recon_spike3";
const VALID = { SPIKE_3_DATABASE_URL: DATABASE_URL, SPIKE_3D_AUTH_SECRET: SECRET } as const;

function errorsOf(env: Record<string, string | undefined>): readonly StackEnvError[] {
  const result = parseStackEnv(env);
  if (result.ok) throw new Error("expected the environment to be refused");
  return result.errors;
}

describe("parseStackEnv", () => {
  it("accepts the two required variables and fills in the defaults", () => {
    expect(parseStackEnv(VALID)).toEqual({
      ok: true,
      config: {
        databaseUrl: DATABASE_URL,
        secret: SECRET,
        publicOrigin: DEFAULT_PUBLIC_ORIGIN,
        host: DEFAULT_API_HOST,
        port: DEFAULT_API_PORT,
        trustProxy: { kind: "off" },
        loginLimit: false,
      },
    });
  });

  it("uses the defaults the .env.example documents: API 4100 (not the dev API's 4000), origin 8081", () => {
    expect(DEFAULT_API_PORT).toBe(4100);
    expect(DEFAULT_PUBLIC_ORIGIN).toBe("http://localhost:8081");
    expect(DEFAULT_API_HOST).toBe("127.0.0.1");
  });

  it("takes every optional variable, and prints the origin without a trailing slash", () => {
    const result = parseStackEnv({
      ...VALID,
      SPIKE_3D_PUBLIC_ORIGIN: "http://localhost:9090/",
      SPIKE_3D_API_HOST: "0.0.0.0",
      SPIKE_3D_API_PORT: "4200",
    });
    expect(result).toMatchObject({
      ok: true,
      config: { publicOrigin: "http://localhost:9090", host: "0.0.0.0", port: 4200 },
    });
  });

  it("reads a blank optional variable as unset, as a .env line `NAME=` means", () => {
    const result = parseStackEnv({
      ...VALID,
      SPIKE_3D_PUBLIC_ORIGIN: "  ",
      SPIKE_3D_API_HOST: "",
      SPIKE_3D_API_PORT: " ",
    });
    expect(result).toMatchObject({
      ok: true,
      config: { publicOrigin: DEFAULT_PUBLIC_ORIGIN, host: DEFAULT_API_HOST, port: 4100 },
    });
  });

  it("reports every problem at once, so one run shows the whole fix", () => {
    const errors = errorsOf({});
    expect(errors).toContainEqual({ kind: "database", error: { kind: "missing" } });
    expect(errors).toContainEqual({ kind: "missing", variable: "SPIKE_3D_AUTH_SECRET" });
    expect(errors).toHaveLength(2);
  });

  it("refuses a missing, blank or short secret, and never prints it", () => {
    expect(errorsOf({ SPIKE_3_DATABASE_URL: DATABASE_URL })).toEqual([
      { kind: "missing", variable: "SPIKE_3D_AUTH_SECRET" },
    ]);
    expect(errorsOf({ SPIKE_3_DATABASE_URL: DATABASE_URL, SPIKE_3D_AUTH_SECRET: "   " })).toEqual([
      { kind: "missing", variable: "SPIKE_3D_AUTH_SECRET" },
    ]);

    const short = "too-short-and-private";
    const errors = errorsOf({ ...VALID, SPIKE_3D_AUTH_SECRET: short });
    expect(errors).toHaveLength(1);
    for (const error of errors) {
      const text = `${describeStackEnvError(error)} ${JSON.stringify(error)}`;
      expect(text).toContain(`at least ${SECRET_MIN_LENGTH}`);
      expect(text).not.toContain(short);
    }
  });

  it("keeps a secret exactly as given (no trimming)", () => {
    const padded = ` ${SECRET} `;
    expect(parseStackEnv({ ...VALID, SPIKE_3D_AUTH_SECRET: padded })).toMatchObject({
      ok: true,
      config: { secret: padded },
    });
  });

  it("refuses any database but recon_spike3, and the message never holds the URL", () => {
    const errors = errorsOf({
      SPIKE_3_DATABASE_URL: "postgresql://postgres:pa55word-do-not-print@127.0.0.1:5432/recon",
      SPIKE_3D_AUTH_SECRET: SECRET,
    });
    expect(errors).toEqual([
      { kind: "database", error: { kind: "wrong_database", found: "recon" } },
    ]);
    for (const error of errors) {
      expect(describeStackEnvError(error)).not.toContain("pa55word");
    }
  });

  it("refuses a public origin that is not a bare http(s) origin", () => {
    for (const origin of [
      "localhost:8081",
      "ftp://localhost",
      "http://localhost:8081/api",
      "http://localhost:8081/?x=1",
      "http://localhost:8081/#top",
    ]) {
      const errors = errorsOf({ ...VALID, SPIKE_3D_PUBLIC_ORIGIN: origin });
      expect(errors, origin).toEqual([
        expect.objectContaining({ kind: "invalid", variable: "SPIKE_3D_PUBLIC_ORIGIN" }),
      ]);
    }
  });

  it("refuses a port that is not a whole number from 1 to 65535", () => {
    for (const port of ["0", "65536", "-1", "40.5", "4e3", "abc", "0x1000", "123456"]) {
      expect(errorsOf({ ...VALID, SPIKE_3D_API_PORT: port }), port).toEqual([
        expect.objectContaining({ kind: "invalid", variable: "SPIKE_3D_API_PORT" }),
      ]);
    }
    for (const port of ["1", "4100", "65535"]) {
      expect(parseStackEnv({ ...VALID, SPIKE_3D_API_PORT: port }).ok, port).toBe(true);
    }
  });

  it("refuses a host that is not a name or an address", () => {
    for (const host of ["http://127.0.0.1", "a b", "127.0.0.1;rm", "a/b", "x".repeat(254)]) {
      expect(errorsOf({ ...VALID, SPIKE_3D_API_HOST: host }), host).toEqual([
        expect.objectContaining({ kind: "invalid", variable: "SPIKE_3D_API_HOST" }),
      ]);
    }
    for (const host of ["127.0.0.1", "0.0.0.0", "localhost", "::1"]) {
      expect(parseStackEnv({ ...VALID, SPIKE_3D_API_HOST: host }).ok, host).toBe(true);
    }
  });

  it("describes each kind of error in one line that names the variable", () => {
    expect(describeStackEnvError({ kind: "missing", variable: "SPIKE_3D_AUTH_SECRET" })).toBe(
      "SPIKE_3D_AUTH_SECRET is not set. See .env.example.",
    );
    expect(
      describeStackEnvError({ kind: "invalid", variable: "SPIKE_3D_API_PORT", reason: "nope" }),
    ).toBe("SPIKE_3D_API_PORT is invalid: nope");
    expect(describeStackEnvError({ kind: "database", error: { kind: "missing" } })).toBe(
      "SPIKE_3_DATABASE_URL is not set.",
    );
  });
});

describe("parseStackUrl", () => {
  it("accepts a bare origin, with or without the slash", () => {
    expect(parseStackUrl("http://localhost:8081")).toEqual({
      ok: true,
      origin: "http://localhost:8081",
    });
    expect(parseStackUrl(" https://parity.example/ ")).toEqual({
      ok: true,
      origin: "https://parity.example",
    });
  });

  it("says `missing` for an unset or blank value, so the stack test can skip itself", () => {
    expect(parseStackUrl(undefined)).toEqual({ ok: false, reason: "missing" });
    expect(parseStackUrl("")).toEqual({ ok: false, reason: "missing" });
    expect(parseStackUrl("  ")).toEqual({ ok: false, reason: "missing" });
  });

  it("refuses anything else, so a typo cannot send the test somewhere unintended", () => {
    for (const value of [
      "localhost:8081",
      "ftp://localhost",
      "http://localhost:8081/api/v1",
      "http://localhost:8081/?a=1",
      "not a url",
    ]) {
      expect(parseStackUrl(value), value).toEqual({ ok: false, reason: "not_an_origin" });
    }
  });
});

describe("parseStackEnv, 3F settings (T0b.6)", () => {
  it("reads the proxy and the limiter, and both are off when unset", () => {
    expect(parseStackEnv(VALID)).toMatchObject({
      ok: true,
      config: { trustProxy: { kind: "off" }, loginLimit: false },
    });
    expect(
      parseStackEnv({
        ...VALID,
        SPIKE_3F_TRUST_PROXY: "127.0.0.1, 172.16.0.0/12",
        SPIKE_3F_LOGIN_LIMIT: "ON",
      }),
    ).toMatchObject({
      ok: true,
      config: {
        trustProxy: { kind: "addresses", addresses: ["127.0.0.1", "172.16.0.0/12"] },
        loginLimit: true,
      },
    });
  });

  it("reads blank values as unset, as a .env line `NAME=` means", () => {
    expect(
      parseStackEnv({ ...VALID, SPIKE_3F_TRUST_PROXY: "", SPIKE_3F_LOGIN_LIMIT: " " }),
    ).toMatchObject({ ok: true, config: { trustProxy: { kind: "off" }, loginLimit: false } });
  });

  it.each(["true", "*", "1", "0.0.0.0/0", "nginx"])(
    "refuses SPIKE_3F_TRUST_PROXY=%s, with a message that names the variable and not the value",
    (value) => {
      const errors = errorsOf({ ...VALID, SPIKE_3F_TRUST_PROXY: value });
      expect(errors).toHaveLength(1);
      const message = describeStackEnvError(errors[0] as StackEnvError);
      expect(message).toContain("SPIKE_3F_TRUST_PROXY");
      if (value.length > 3) expect(message).not.toContain(value);
    },
  );

  it("refuses a limiter value that is not on or off, and reports it with the other problems", () => {
    const errors = errorsOf({ SPIKE_3F_LOGIN_LIMIT: "yes", SPIKE_3F_TRUST_PROXY: "true" });
    expect(errors.map((error) => error.kind).sort()).toEqual([
      "database",
      "invalid",
      "missing",
      "trust_proxy",
    ]);
    expect(errors.map(describeStackEnvError).join("\n")).toContain("SPIKE_3F_LOGIN_LIMIT");
  });
});
