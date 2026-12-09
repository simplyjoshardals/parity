import { headers } from "next/headers";
import { createApi, type Api } from "./create-api";
import { makeFetcher } from "./fetcher";

// Server Components only: `next/headers` does not build into a client bundle.

const DEV_API_ORIGIN = "http://127.0.0.1:4000";
// BACKEND_CONTRACT.md section 1. The API replaces any id that does not match.
const VALID_CORRELATION_ID = /^[A-Za-z0-9._-]{1,64}$/;

/** `API_INTERNAL_URL` is an origin only. Throws on a missing or wrong value: it is a setup bug. */
export function apiBaseUrl(value: string | undefined, nodeEnv: string | undefined): string {
  const mayDefault = nodeEnv === "development" || nodeEnv === "test";
  const text = value || (mayDefault ? DEV_API_ORIGIN : undefined);
  if (!text) throw new Error("API_INTERNAL_URL is required outside development.");

  const url = URL.canParse(text) ? new URL(text) : null;
  const isOrigin =
    url !== null &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.href === `${url.origin}/`;
  if (!isOrigin) {
    throw new Error("API_INTERNAL_URL must be an origin such as http://127.0.0.1:4000.");
  }
  return `${url.origin}/api/v1`;
}

/** A client for the current request: it forwards that user's cookie, so never keep or share it. */
export async function serverApi(): Promise<Api> {
  const incoming = await headers();
  // The raw header. `cookies().toString()` re-encodes values, so they would not arrive as sent.
  const cookie = incoming.get("cookie");
  const received = incoming.get("x-correlation-id");
  const correlationId =
    received && VALID_CORRELATION_ID.test(received) ? received : crypto.randomUUID();

  return createApi(
    makeFetcher({
      baseUrl: apiBaseUrl(process.env.API_INTERNAL_URL, process.env.NODE_ENV),
      headers: { "x-correlation-id": correlationId, ...(cookie && { cookie }) },
    }),
  );
}
