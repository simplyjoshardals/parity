// Spike 1 (T0b.7): validation of the one environment value the spike reads, SPIKE_1_DATABASE_URL.
// A pure function: it takes the raw value in and returns a typed result. It never reads
// process.env, and no error it returns contains the URL, because the URL holds a password.
//
// Why the database name is checked: the harness DROPs and TRUNCATEs its three spike_* tables and
// runs up to 16 writers. The table names would not collide with the project's, but a wrong URL
// (the dev database, a shared one) must not get that treatment, so anything but recon_spike1 is
// refused here, before a connection is opened. Same rule as spikes/spike-3-fastify/src/env.ts.

export const SPIKE_DATABASE_NAME = "recon_spike1";
export const SPIKE_DATABASE_VARIABLE = "SPIKE_1_DATABASE_URL";

export type SpikeDatabaseUrlError =
  | { readonly kind: "missing" }
  | { readonly kind: "invalid_url"; readonly reason: string }
  | { readonly kind: "wrong_database"; readonly found: string };

export type SpikeDatabaseUrlResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly error: SpikeDatabaseUrlError };

export function parseSpikeDatabaseUrl(raw: string | undefined): SpikeDatabaseUrlResult {
  const trimmed = raw?.trim();
  if (!trimmed) return { ok: false, error: { kind: "missing" } };

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: { kind: "invalid_url", reason: "not a valid URL" } };
  }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    return {
      ok: false,
      error: { kind: "invalid_url", reason: "the scheme must be postgresql:// or postgres://" },
    };
  }

  let database: string;
  try {
    database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  } catch {
    return { ok: false, error: { kind: "invalid_url", reason: "the database name is not valid" } };
  }
  if (database !== SPIKE_DATABASE_NAME) {
    return { ok: false, error: { kind: "wrong_database", found: database } };
  }
  return { ok: true, url: trimmed };
}

export function describeSpikeDatabaseUrlError(error: SpikeDatabaseUrlError): string {
  switch (error.kind) {
    case "missing":
      return `${SPIKE_DATABASE_VARIABLE} is not set.`;
    case "invalid_url":
      return `${SPIKE_DATABASE_VARIABLE} is invalid: ${error.reason}.`;
    case "wrong_database":
      return `${SPIKE_DATABASE_VARIABLE} must point at the database ${SPIKE_DATABASE_NAME} (found "${error.found}"). The spike drops and truncates tables, so it never runs on any other database.`;
  }
}
