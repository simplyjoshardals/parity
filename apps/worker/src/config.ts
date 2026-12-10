// Validation of the worker's environment variables. A pure function, in the same style as the API's
// config.ts: values in, typed result out, and it never reads process.env itself. No secret ever
// appears in an error: reasons are fixed strings, and the URL is never echoed.
//
// The worker has its OWN database variable. DATABASE_URL is the API's login (recon_api_login), which
// may only read worker_heartbeat. The worker must log in as recon_worker_login to write it.

export const LOG_LEVELS = ["fatal", "error", "warn", "info", "debug", "trace", "silent"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const WORKER_VARIABLES = ["LOG_LEVEL", "WORKER_DATABASE_URL"] as const;
export type WorkerVariable = (typeof WORKER_VARIABLES)[number];

export type WorkerEnv = {
  readonly logLevel: LogLevel;
  /** What the running worker connects with (the recon_worker login). Never the API's or the owner's. */
  readonly databaseUrl: string;
};

export type WorkerEnvError =
  | { readonly kind: "missing"; readonly variable: WorkerVariable }
  | { readonly kind: "invalid"; readonly variable: WorkerVariable; readonly reason: string };

export type WorkerEnvResult =
  | { readonly ok: true; readonly value: WorkerEnv }
  | { readonly ok: false; readonly errors: readonly WorkerEnvError[] };

const DEFAULT_LOG_LEVEL: LogLevel = "info";

type Parsed<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: WorkerEnvError };

const fail = (variable: WorkerVariable, reason: string): { ok: false; error: WorkerEnvError } => ({
  ok: false,
  error: { kind: "invalid", variable, reason },
});

function parseLogLevel(raw: string | undefined): Parsed<LogLevel> {
  const text = raw?.trim();
  if (!text) return { ok: true, value: DEFAULT_LOG_LEVEL };
  const level = LOG_LEVELS.find((candidate) => candidate === text);
  if (!level) return fail("LOG_LEVEL", `must be one of ${LOG_LEVELS.join(", ")}`);
  return { ok: true, value: level };
}

// The same checks as the API's parseDatabaseUrl, for another variable name. Merging the two is a
// refactor of existing code, so it is left for a later task.
function parseDatabaseUrl(raw: string | undefined): Parsed<string> {
  const text = raw?.trim();
  if (!text) return { ok: false, error: { kind: "missing", variable: "WORKER_DATABASE_URL" } };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return fail("WORKER_DATABASE_URL", "not a valid URL");
  }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    return fail("WORKER_DATABASE_URL", "must start with postgresql:// (or postgres://)");
  }
  if (!url.hostname) return fail("WORKER_DATABASE_URL", "must include a host");
  if (!url.username) return fail("WORKER_DATABASE_URL", "must include a user name");
  if (!url.pathname.replace(/^\//, "")) return fail("WORKER_DATABASE_URL", "must name a database");
  return { ok: true, value: text };
}

/** Checks every variable and reports all problems at once, so one run fixes the whole file. */
export function parseWorkerEnv(env: Readonly<Record<string, string | undefined>>): WorkerEnvResult {
  const logLevel = parseLogLevel(env["LOG_LEVEL"]);
  const databaseUrl = parseDatabaseUrl(env["WORKER_DATABASE_URL"]);

  if (logLevel.ok && databaseUrl.ok) {
    return { ok: true, value: { logLevel: logLevel.value, databaseUrl: databaseUrl.value } };
  }
  const errors: WorkerEnvError[] = [];
  if (!logLevel.ok) errors.push(logLevel.error);
  if (!databaseUrl.ok) errors.push(databaseUrl.error);
  return { ok: false, errors };
}

export function describeWorkerEnvError(error: WorkerEnvError): string {
  switch (error.kind) {
    case "missing":
      return `${error.variable} is not set. Copy .env.example to .env and keep the ${error.variable} line.`;
    case "invalid":
      return `${error.variable} is not usable: ${error.reason}.`;
  }
}
