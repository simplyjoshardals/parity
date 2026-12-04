// Validation of the two database connection URLs, and classification of connection failures.
// Pure functions: they take values in and return typed results, so they never read process.env
// or touch the network. Passwords never appear in any error, message or log line produced here.

export const DATABASE_VARIABLES = ["DATABASE_URL", "MIGRATION_DATABASE_URL"] as const;
export type DatabaseVariable = (typeof DATABASE_VARIABLES)[number];

export type DatabaseEnv = {
  /** What the running app connects with (the API login). */
  readonly runtimeUrl: string;
  /** What the Prisma CLI connects with (the owner login). */
  readonly migrationUrl: string;
};

export type DatabaseEnvError =
  | { readonly kind: "missing"; readonly variable: DatabaseVariable }
  | { readonly kind: "invalid_url"; readonly variable: DatabaseVariable; readonly reason: string }
  | { readonly kind: "same_role"; readonly username: string };

export type DatabaseEnvResult =
  | { readonly ok: true; readonly value: DatabaseEnv }
  | { readonly ok: false; readonly errors: readonly DatabaseEnvError[] };

type ParsedUrl =
  | { readonly ok: true; readonly url: string; readonly username: string }
  | { readonly ok: false; readonly error: DatabaseEnvError };

/** decodeURIComponent that returns undefined instead of throwing on bad percent-encoding. */
function decode(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

function parseUrl(variable: DatabaseVariable, raw: string | undefined): ParsedUrl {
  const invalid = (reason: string): ParsedUrl => ({
    ok: false,
    error: { kind: "invalid_url", variable, reason },
  });

  const trimmed = raw?.trim();
  if (!trimmed) return { ok: false, error: { kind: "missing", variable } };

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return invalid("not a valid URL");
  }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    return invalid("must start with postgresql:// (or postgres://)");
  }
  if (!url.hostname) return invalid("must include a host");

  const username = decode(url.username);
  if (username === undefined) return invalid("the user name has invalid percent-encoding");
  if (!username) return invalid("must include a user name");

  const database = decode(url.pathname.replace(/^\//, ""));
  if (database === undefined) return invalid("the database name has invalid percent-encoding");
  if (!database) return invalid("must name a database");

  return { ok: true, url: trimmed, username };
}

/**
 * Checks DATABASE_URL and MIGRATION_DATABASE_URL. Reports every problem at once.
 * The two must log in as different users: the running app must never hold the owner's login.
 */
export function parseDatabaseEnv(
  env: Readonly<Record<string, string | undefined>>,
): DatabaseEnvResult {
  const runtime = parseUrl("DATABASE_URL", env["DATABASE_URL"]);
  const migration = parseUrl("MIGRATION_DATABASE_URL", env["MIGRATION_DATABASE_URL"]);

  const errors: DatabaseEnvError[] = [];
  if (!runtime.ok) errors.push(runtime.error);
  if (!migration.ok) errors.push(migration.error);
  if (runtime.ok && migration.ok && runtime.username === migration.username) {
    errors.push({ kind: "same_role", username: runtime.username });
  }

  if (errors.length > 0 || !runtime.ok || !migration.ok) return { ok: false, errors };
  return { ok: true, value: { runtimeUrl: runtime.url, migrationUrl: migration.url } };
}

export function describeDatabaseEnvError(error: DatabaseEnvError): string {
  switch (error.kind) {
    case "missing":
      return `${error.variable} is not set. Copy .env.example to .env and keep the ${error.variable} line.`;
    case "invalid_url":
      return `${error.variable} is not a usable connection URL: ${error.reason}.`;
    case "same_role":
      return (
        `DATABASE_URL and MIGRATION_DATABASE_URL both log in as "${error.username}". ` +
        "The running app must not use the migration login: DATABASE_URL takes the API login, " +
        "MIGRATION_DATABASE_URL the owner login."
      );
  }
}

/** A URL that is safe to print: user, host, port and database only. No password, no query. */
export function redactUrl(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.username}@${url.hostname}${url.port ? `:${url.port}` : ""}${url.pathname}`;
  } catch {
    return "(invalid URL)";
  }
}

/** Masks the password in any scheme://user:password@ found inside free text. */
export function redactSecrets(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+):[^\s@/]*@/gi, "$1:***@");
}

export type DatabaseFailureKind =
  "bad_credentials" | "unreachable" | "database_missing" | "permission_denied" | "unknown";

export type DatabaseFailure = {
  readonly kind: DatabaseFailureKind;
  readonly message: string;
};

const BAD_CREDENTIALS = new Set(["28P01", "28000", "P1000"]);
const UNREACHABLE = new Set([
  "DatabaseNotReachable",
  "ECONNREFUSED",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "P1001",
]);
const DATABASE_MISSING = new Set(["DatabaseDoesNotExist", "3D000", "P1003"]);
const PERMISSION_DENIED = new Set(["42501"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Every string that might name the failure. Prisma 7 with the pg adapter wraps driver errors as
 * code P2010 and puts the real cause in meta.driverAdapterError.cause (a `kind` such as
 * DatabaseNotReachable, or the Postgres code in `originalCode`). Raw pg and Node errors carry
 * the code at the top level.
 */
function signalsOf(error: unknown): string[] {
  if (!isRecord(error)) return [];
  const meta = error["meta"];
  const adapterError = isRecord(meta) ? meta["driverAdapterError"] : undefined;
  const cause = isRecord(adapterError) ? adapterError["cause"] : undefined;
  const candidates = [
    error["code"],
    isRecord(cause) ? cause["kind"] : undefined,
    isRecord(cause) ? cause["originalCode"] : undefined,
    isRecord(cause) ? cause["code"] : undefined,
  ];
  return candidates.filter((value): value is string => typeof value === "string");
}

/** Postgres' own wording, when Prisma passes it along (it holds no secrets). */
function originalMessageOf(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined;
  const meta = error["meta"];
  const adapterError = isRecord(meta) ? meta["driverAdapterError"] : undefined;
  const cause = isRecord(adapterError) ? adapterError["cause"] : undefined;
  const message = isRecord(cause) ? cause["originalMessage"] : undefined;
  return typeof message === "string" ? message : undefined;
}

/** One line, no stray whitespace: Prisma messages span several lines and start with a newline. */
const oneLine = (text: string): string => redactSecrets(text.replace(/\s+/g, " ").trim());

/**
 * Turns anything thrown while talking to the database into one of a few kinds a caller can
 * branch on. Never throws, whatever it is given.
 */
export function classifyDatabaseError(error: unknown): DatabaseFailure {
  const signals = signalsOf(error);

  if (signals.some((signal) => BAD_CREDENTIALS.has(signal))) {
    return { kind: "bad_credentials", message: "The database refused the user name or password." };
  }
  if (signals.some((signal) => UNREACHABLE.has(signal))) {
    return {
      kind: "unreachable",
      message:
        "Could not reach the database server. Is it running (docker compose up -d --wait db), " +
        "and are the host and port in the URL right?",
    };
  }
  if (signals.some((signal) => DATABASE_MISSING.has(signal))) {
    return {
      kind: "database_missing",
      message: "The server is up, but the database named in the URL does not exist.",
    };
  }

  const original = originalMessageOf(error);
  if (signals.some((signal) => PERMISSION_DENIED.has(signal))) {
    return {
      kind: "permission_denied",
      message: `Permission denied: ${original ? oneLine(original) : "the login lacks the privilege"}.`,
    };
  }

  const text =
    original ??
    (error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Unrecognised error (no message)");
  return { kind: "unknown", message: oneLine(text) };
}
