// Validation of the API's environment variables. A pure function: it takes values in and returns
// a typed result, so it never reads process.env itself. Same style as packages/db database-env.ts.
// No secret ever appears in an error: reasons are fixed strings, and the URL is never echoed.

export const LOG_LEVELS = ["fatal", "error", "warn", "info", "debug", "trace", "silent"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const API_VARIABLES = ["HOST", "PORT", "LOG_LEVEL", "DATABASE_URL"] as const;
export type ApiVariable = (typeof API_VARIABLES)[number];

export type ApiEnv = {
  readonly host: string;
  readonly port: number;
  readonly logLevel: LogLevel;
  /** What the running API connects with (the recon_api login). The owner login is never needed here. */
  readonly databaseUrl: string;
};

export type ApiEnvError =
  | { readonly kind: "missing"; readonly variable: ApiVariable }
  | { readonly kind: "invalid"; readonly variable: ApiVariable; readonly reason: string };

export type ApiEnvResult =
  | { readonly ok: true; readonly value: ApiEnv }
  | { readonly ok: false; readonly errors: readonly ApiEnvError[] };

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 4000;
const DEFAULT_LOG_LEVEL: LogLevel = "info";

type Parsed<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: ApiEnvError };

const fail = (variable: ApiVariable, reason: string): { ok: false; error: ApiEnvError } => ({
  ok: false,
  error: { kind: "invalid", variable, reason },
});

function parsePort(raw: string | undefined): Parsed<number> {
  const text = raw?.trim();
  if (!text) return { ok: true, value: DEFAULT_PORT };
  if (!/^\d+$/.test(text)) return fail("PORT", "must be a whole number");
  const port = Number(text);
  if (port < 1 || port > 65535) return fail("PORT", "must be between 1 and 65535");
  return { ok: true, value: port };
}

function parseLogLevel(raw: string | undefined): Parsed<LogLevel> {
  const text = raw?.trim();
  if (!text) return { ok: true, value: DEFAULT_LOG_LEVEL };
  const level = LOG_LEVELS.find((candidate) => candidate === text);
  if (!level) return fail("LOG_LEVEL", `must be one of ${LOG_LEVELS.join(", ")}`);
  return { ok: true, value: level };
}

function parseHost(raw: string | undefined): Parsed<string> {
  const text = raw?.trim();
  return { ok: true, value: text ? text : DEFAULT_HOST };
}

function parseDatabaseUrl(raw: string | undefined): Parsed<string> {
  const text = raw?.trim();
  if (!text) return { ok: false, error: { kind: "missing", variable: "DATABASE_URL" } };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return fail("DATABASE_URL", "not a valid URL");
  }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    return fail("DATABASE_URL", "must start with postgresql:// (or postgres://)");
  }
  if (!url.hostname) return fail("DATABASE_URL", "must include a host");
  if (!url.username) return fail("DATABASE_URL", "must include a user name");
  if (!url.pathname.replace(/^\//, "")) return fail("DATABASE_URL", "must name a database");
  return { ok: true, value: text };
}

/** Checks every variable and reports all problems at once, so one run fixes the whole file. */
export function parseApiEnv(env: Readonly<Record<string, string | undefined>>): ApiEnvResult {
  const host = parseHost(env["HOST"]);
  const port = parsePort(env["PORT"]);
  const logLevel = parseLogLevel(env["LOG_LEVEL"]);
  const databaseUrl = parseDatabaseUrl(env["DATABASE_URL"]);

  if (host.ok && port.ok && logLevel.ok && databaseUrl.ok) {
    return {
      ok: true,
      value: {
        host: host.value,
        port: port.value,
        logLevel: logLevel.value,
        databaseUrl: databaseUrl.value,
      },
    };
  }

  const errors: ApiEnvError[] = [];
  for (const result of [host, port, logLevel, databaseUrl]) {
    if (!result.ok) errors.push(result.error);
  }
  return { ok: false, errors };
}

export function describeApiEnvError(error: ApiEnvError): string {
  switch (error.kind) {
    case "missing":
      return `${error.variable} is not set. Copy .env.example to .env and keep the ${error.variable} line.`;
    case "invalid":
      return `${error.variable} is not usable: ${error.reason}.`;
  }
}
