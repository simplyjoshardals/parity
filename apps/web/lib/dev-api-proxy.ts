// The development alternative to the Caddy service (T0.13, docs/adr/0013-single-origin.md).
// `next dev` rewrites /api/* to the API, so http://localhost:3000 is one origin without Docker.
// It is dev only: a production build gets no rewrites, and production uses the proxy.
// This file imports nothing, because next.config.ts loads it before Next itself is running.

export type DevRewrite = { readonly source: string; readonly destination: string };

const DEFAULT_API_ORIGIN = "http://127.0.0.1:4000";

/**
 * Same rule as `apiBaseUrl` in lib/api/server.ts: an origin and nothing else. A path would be
 * doubled by the rewrite, and a bad value is a setup mistake that should stop the dev server.
 */
function apiOrigin(raw: string | undefined): string {
  const value = raw === undefined || raw === "" ? DEFAULT_API_ORIGIN : raw;
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (
    url === undefined ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.href !== `${url.origin}/`
  ) {
    throw new Error("API_INTERNAL_URL must be an origin such as http://127.0.0.1:4000.");
  }
  return url.origin;
}

/**
 * Rewrites for `next dev`. The `/api` prefix is kept, because the API serves `/api/v1/...` itself.
 * Anything other than NODE_ENV=development gets none, and its API_INTERNAL_URL is not even read.
 */
export function devApiRewrites(
  nodeEnv: string | undefined,
  apiInternalUrl: string | undefined,
): DevRewrite[] {
  if (nodeEnv !== "development") return [];
  return [{ source: "/api/:path*", destination: `${apiOrigin(apiInternalUrl)}/api/:path*` }];
}
