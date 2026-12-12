// Spike 3B (T0b.2): validation of the one environment value the spike reads, SPIKE_3_DATABASE_URL.
// A pure function: it takes the raw value in and returns a typed result. It never reads
// process.env, and no error it returns contains the URL, because the URL holds a password.
//
// Why the database name is checked: test/db-setup.ts DROPS the four auth tables before it recreates
// them. Pointed at the dev database `recon` that would destroy the real tables, so anything but
// recon_spike3 is refused here, before a connection is opened.

export const SPIKE_DATABASE_NAME = "recon_spike3";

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
      return "SPIKE_3_DATABASE_URL is not set.";
    case "invalid_url":
      return `SPIKE_3_DATABASE_URL is invalid: ${error.reason}.`;
    case "wrong_database":
      return `SPIKE_3_DATABASE_URL must point at the database ${SPIKE_DATABASE_NAME} (found "${error.found}"). The spike tests drop tables, so they never run on any other database.`;
  }
}
