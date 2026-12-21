// Spike 2C (T0b.11): validation of the three role URLs the privilege and process tests read, one
// per login. A pure function, like src/env.ts: it takes the raw values in, returns a typed result,
// never reads process.env, and no error it returns contains a URL, because a URL holds a password.
//
// Two checks per URL, both before a connection is opened:
//   1. the database is recon_spike2 (the same rule as SPIKE_2_DATABASE_URL, reused from env.ts);
//   2. the login is the one the variable is named for. A test that says "as the API role" is worth
//      nothing if the URL quietly logs in as the superuser, so a mismatch is refused.
import { parseSpikeDatabaseUrl, type SpikeDatabaseUrlError } from "./env.js";

export const ROLE_URL_VARIABLES = {
  owner: "SPIKE_2_OWNER_DATABASE_URL",
  api: "SPIKE_2_API_DATABASE_URL",
  worker: "SPIKE_2_WORKER_DATABASE_URL",
} as const;

/** The dev login each variable must use (infra/postgres/init/02-dev-login-roles.sh). */
export const ROLE_LOGINS = {
  owner: "recon_owner_login",
  api: "recon_api_login",
  worker: "recon_worker_login",
} as const;

/** The NOLOGIN group role each login inherits from (migration 0001). */
export const ROLE_GROUPS = {
  owner: "recon_owner",
  api: "recon_api",
  worker: "recon_worker",
} as const;

export type SpikeRole = keyof typeof ROLE_LOGINS;
export const SPIKE_ROLES = ["owner", "api", "worker"] as const satisfies readonly SpikeRole[];

export interface RoleUrls {
  readonly owner: string;
  readonly api: string;
  readonly worker: string;
}

export type RoleUrlsError =
  | { readonly kind: "missing"; readonly role: SpikeRole }
  | {
      readonly kind: "database_url";
      readonly role: SpikeRole;
      readonly error: SpikeDatabaseUrlError;
    }
  | { readonly kind: "wrong_login"; readonly role: SpikeRole; readonly found: string };

export type RoleUrlsResult =
  | { readonly ok: true; readonly value: RoleUrls }
  | { readonly ok: false; readonly error: RoleUrlsError };

function parseOne(
  role: SpikeRole,
  raw: string | undefined,
): { ok: true; url: string } | { ok: false; error: RoleUrlsError } {
  const database = parseSpikeDatabaseUrl(raw);
  if (!database.ok) {
    return database.error.kind === "missing"
      ? { ok: false, error: { kind: "missing", role } }
      : { ok: false, error: { kind: "database_url", role, error: database.error } };
  }
  // parseSpikeDatabaseUrl already proved this parses.
  let login: string; 
  try {
    login = decodeURIComponent(new URL(database.url).username);
  } catch {
    return {
      ok: false,
      error: { kind: "database_url", role, error: { kind: "invalid_url", reason: "bad login" } },
    };
  }
  if (login !== ROLE_LOGINS[role]) {
    return { ok: false, error: { kind: "wrong_login", role, found: login } };
  }
  return { ok: true, url: database.url };
}

export function parseRoleUrls(env: Readonly<Record<string, string | undefined>>): RoleUrlsResult {
  const owner = parseOne("owner", env[ROLE_URL_VARIABLES.owner]);
  if (!owner.ok) return owner;
  const api = parseOne("api", env[ROLE_URL_VARIABLES.api]);
  if (!api.ok) return api;
  const worker = parseOne("worker", env[ROLE_URL_VARIABLES.worker]);
  if (!worker.ok) return worker;
  return { ok: true, value: { owner: owner.url, api: api.url, worker: worker.url } };
}

export function describeRoleUrlsError(error: RoleUrlsError): string {
  const variable = ROLE_URL_VARIABLES[error.role];
  switch (error.kind) {
    case "missing":
      return `${variable} is not set.`;
    case "database_url":
      return `${variable} is not usable (${error.error.kind}). It must point at the database recon_spike2.`;
    case "wrong_login":
      return `${variable} must log in as ${ROLE_LOGINS[error.role]} (found "${error.found}").`;
  }
}

const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * Returns the URL with `options=-c role=<group>`, so every connection runs `SET ROLE <group>`
 * on start. The project's rule is that migrations log in as the owner login and become
 * recon_owner first (docs/SETUP.md, "Database"), so the objects they create belong to recon_owner
 * and not to the login. pg-boss cannot issue a SET ROLE itself, but the driver passes `options`
 * through. Refuses a name that is not a plain lower-case identifier.
 */
export function withSessionRole(url: string, groupRole: string): string {
  if (!ROLE_NAME.test(groupRole)) throw new Error("the role name is not a plain identifier");
  const parsed = new URL(url);
  parsed.searchParams.set("options", `-c role=${groupRole}`);
  return parsed.toString();
}
