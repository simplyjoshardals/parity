// Spike 3D (T0b.4): the environment of the live API process (`pnpm --filter @parity/spike-3 stack:serve`)
// and of the stack test. Pure functions: a record goes in and a typed result comes out. Nothing here
// reads process.env (src/stack-server.ts does, once), so the tests control every value. No error
// message holds a secret or a URL, because a database URL holds a password.
//
// The variables, all optional except the first two:
//   SPIKE_3_DATABASE_URL     the throwaway database, checked by env.ts (must be recon_spike3)
//   SPIKE_3D_AUTH_SECRET     at least 32 characters; signs the session cookie
//   SPIKE_3D_PUBLIC_ORIGIN   the origin the BROWSER sees, i.e. Caddy's. Default http://localhost:8081
//   SPIKE_3D_API_HOST        where the API listens. Default 127.0.0.1
//   SPIKE_3D_API_PORT        Default 4100 (the dev API is 4000, so both can run)
// 3F (T0b.6) adds two, both off unless set, so the 3D stack behaves exactly as before:
//   SPIKE_3F_TRUST_PROXY     the proxy's address as the API sees it (trust-proxy.ts). Default off.
//   SPIKE_3F_LOGIN_LIMIT     on or off. Turns the login rate limit on. Default off.
import { assertAuthOptions, SECRET_MIN_LENGTH } from "./auth.js";
import {
  describeSpikeDatabaseUrlError,
  parseSpikeDatabaseUrl,
  type SpikeDatabaseUrlError,
} from "./env.js";
import {
  describeTrustProxyProblem,
  parseTrustProxy,
  type TrustProxy,
  type TrustProxyProblem,
} from "./trust-proxy.js";

export const DEFAULT_PUBLIC_ORIGIN = "http://localhost:8081";
export const DEFAULT_API_HOST = "127.0.0.1";
export const DEFAULT_API_PORT = 4100;

export type StackConfig = {
  readonly databaseUrl: string;
  readonly secret: string;
  /** Always a bare origin as `new URL(...).origin` prints it: no path, no trailing slash. */
  readonly publicOrigin: string;
  readonly host: string;
  readonly port: number;
  /** 3F. Which proxy `request.ip` may believe. `off` unless `SPIKE_3F_TRUST_PROXY` names one. */
  readonly trustProxy: TrustProxy;
  /** 3F. Whether the login rate limit is on. */
  readonly loginLimit: boolean;
};

export type StackEnvError =
  | {
      readonly kind: "trust_proxy";
      readonly problem: TrustProxyProblem;
      readonly position: number;
    }
  | { readonly kind: "database"; readonly error: SpikeDatabaseUrlError }
  | { readonly kind: "missing"; readonly variable: string }
  | { readonly kind: "invalid"; readonly variable: string; readonly reason: string };

export type StackEnvResult =
  | { readonly ok: true; readonly config: StackConfig }
  | { readonly ok: false; readonly errors: readonly StackEnvError[] };

type Env = Readonly<Record<string, string | undefined>>;

/** A blank value counts as unset, so `SPIKE_3D_API_PORT=` in a .env file means the default. */
function read(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

/** Runs one of the auth checks and returns its message, so each variable gets its own error. */
function failure(check: () => void): string | undefined {
  try {
    check();
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : "is not valid";
  }
}

// The two checks below reuse assertAuthOptions, so the rules cannot drift from createAuth's. Each is
// run with a valid stand-in for the other field, so only the field under test can fail.
const STAND_IN_SECRET = "x".repeat(SECRET_MIN_LENGTH);
const STAND_IN_ORIGIN = "http://localhost";

export function parseStackEnv(env: Env): StackEnvResult {
  const errors: StackEnvError[] = [];

  const database = parseSpikeDatabaseUrl(env["SPIKE_3_DATABASE_URL"]);
  if (!database.ok) errors.push({ kind: "database", error: database.error });

  // The secret is used exactly as given (not trimmed), but a blank one is "not set".
  const rawSecret = env["SPIKE_3D_AUTH_SECRET"];
  const secret = rawSecret !== undefined && rawSecret.trim() !== "" ? rawSecret : undefined;
  if (secret === undefined) {
    errors.push({ kind: "missing", variable: "SPIKE_3D_AUTH_SECRET" });
  } else {
    const reason = failure(() => assertAuthOptions({ secret, baseURL: STAND_IN_ORIGIN }));
    if (reason !== undefined) {
      errors.push({ kind: "invalid", variable: "SPIKE_3D_AUTH_SECRET", reason });
    }
  }

  const originText = read(env, "SPIKE_3D_PUBLIC_ORIGIN") ?? DEFAULT_PUBLIC_ORIGIN;
  const originReason = failure(() =>
    assertAuthOptions({ secret: STAND_IN_SECRET, baseURL: originText }),
  );
  if (originReason !== undefined) {
    errors.push({ kind: "invalid", variable: "SPIKE_3D_PUBLIC_ORIGIN", reason: originReason });
  }

  const host = read(env, "SPIKE_3D_API_HOST") ?? DEFAULT_API_HOST;
  if (!/^[A-Za-z0-9.:-]{1,253}$/.test(host)) {
    errors.push({
      kind: "invalid",
      variable: "SPIKE_3D_API_HOST",
      reason: "expected a host name or an address, such as 127.0.0.1 or 0.0.0.0.",
    });
  }

  const portText = read(env, "SPIKE_3D_API_PORT");
  const port = portText === undefined ? DEFAULT_API_PORT : Number(portText);
  const portValid =
    portText === undefined || (/^[0-9]{1,5}$/.test(portText) && port >= 1 && port <= 65535);
  if (!portValid) {
    errors.push({
      kind: "invalid",
      variable: "SPIKE_3D_API_PORT",
      reason: "expected a whole number from 1 to 65535.",
    });
  }

  const trust = parseTrustProxy(read(env, "SPIKE_3F_TRUST_PROXY"));
  if (!trust.ok) {
    errors.push({ kind: "trust_proxy", problem: trust.problem, position: trust.position });
  }

  const limitText = read(env, "SPIKE_3F_LOGIN_LIMIT")?.toLowerCase();
  if (limitText !== undefined && limitText !== "on" && limitText !== "off") {
    errors.push({
      kind: "invalid",
      variable: "SPIKE_3F_LOGIN_LIMIT",
      reason: "expected on or off.",
    });
  }

  if (errors.length > 0 || !database.ok || secret === undefined || !trust.ok) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    config: {
      databaseUrl: database.url,
      secret,
      publicOrigin: new URL(originText).origin,
      host,
      port,
      trustProxy: trust.trust,
      loginLimit: limitText === "on",
    },
  };
}

export function describeStackEnvError(error: StackEnvError): string {
  switch (error.kind) {
    case "trust_proxy":
      return describeTrustProxyProblem(error.problem, error.position, "SPIKE_3F_TRUST_PROXY");
    case "database":
      return describeSpikeDatabaseUrlError(error.error);
    case "missing":
      return `${error.variable} is not set. See .env.example.`;
    case "invalid":
      return `${error.variable} is invalid: ${error.reason}`;
  }
}

export type StackUrlResult =
  | { readonly ok: true; readonly origin: string }
  | { readonly ok: false; readonly reason: "missing" | "not_an_origin" };

/**
 * `SPIKE_3D_STACK_URL`: where the stack test knocks, which is Caddy's address as the browser types
 * it, for example http://localhost:8081. A bare http(s) origin and nothing else, so a path typed by
 * mistake cannot make every request in the test go somewhere unintended.
 */
export function parseStackUrl(raw: string | undefined): StackUrlResult {
  const text = raw?.trim();
  if (text === undefined || text === "") return { ok: false, reason: "missing" };
  if (!URL.canParse(text)) return { ok: false, reason: "not_an_origin" };
  const url = new URL(text);
  const isOrigin =
    (url.protocol === "http:" || url.protocol === "https:") && url.href === `${url.origin}/`;
  return isOrigin ? { ok: true, origin: url.origin } : { ok: false, reason: "not_an_origin" };
}
