// Spike 3D (T0b.4): what a Next server component does with the browser's cookie.
// It takes the `cookie` header exactly as the browser sent it, forwards it to `GET /api/v1/me`, and
// turns whatever comes back into one of a few states the page can draw. It decides nothing about
// access: the API says 401 or 200, and this only reports it. Two rules follow from that:
//   - `redirect: "manual"`: if the API ever answered with a redirect, that is reported as a state of
//     its own (`unexpected_redirect`), never followed. Scenario 5 is about the API rejecting the
//     request itself, and a followed redirect would hide the difference.
//   - the cookie goes into one request header and nowhere else. No state holds it, so the page
//     cannot render it.
// Pure on purpose: `fetch` comes in as a parameter, so the tests need no server.
import { z } from "zod";

export const ROLES = ["VIEWER", "ANALYST", "ADMIN"] as const;

/** What `GET /api/v1/me` answers in the spike (spike-3-fastify `Actor`). Unknown fields are dropped. */
export const MeSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  email: z.string(),
  role: z.enum(ROLES),
});
export type Me = z.infer<typeof MeSchema>;

const DeniedSchema = z.object({ code: z.string() });

export const ME_PATH = "/api/v1/me";
/** The spike API's default port (SPIKE_3D_API_PORT). The dev API is 4000, so both can run. */
export const DEFAULT_API_ORIGIN = "http://127.0.0.1:4100";
export const DEFAULT_TIMEOUT_MS = 5_000;

export type MeState =
  | { readonly kind: "signed_in"; readonly user: Me }
  /** The API itself said no. `code` is its problem code, or null when the body held none. */
  | { readonly kind: "rejected"; readonly status: 401 | 403; readonly code: string | null }
  | { readonly kind: "unexpected_redirect"; readonly status: number }
  | { readonly kind: "unexpected_status"; readonly status: number }
  | {
      readonly kind: "invalid_response";
      readonly status: number;
      readonly reason: "not_json" | "wrong_shape";
    }
  | { readonly kind: "unreachable"; readonly reason: "timeout" | "network" }
  | { readonly kind: "misconfigured"; readonly message: string };

export type ApiOriginResult =
  { readonly ok: true; readonly origin: string } | { readonly ok: false; readonly message: string };

/** `API_INTERNAL_URL`: an origin only, like apps/web's. Unset means the spike API's default. */
export function parseApiOrigin(value: string | undefined): ApiOriginResult {
  const text = value?.trim() || DEFAULT_API_ORIGIN;
  const url = URL.canParse(text) ? new URL(text) : null;
  const isOrigin =
    url !== null &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.href === `${url.origin}/`;
  if (!isOrigin) {
    return {
      ok: false,
      message: "API_INTERNAL_URL must be an origin such as http://127.0.0.1:4100.",
    };
  }
  return { ok: true, origin: url.origin };
}

export type FetchMeOptions = {
  /** An origin from `parseApiOrigin`. */
  readonly origin: string;
  /** The incoming `cookie` header as it arrived, or null. An empty string counts as none. */
  readonly cookie: string | null;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
};

export async function fetchMe(
  options: FetchMeOptions,
): Promise<Exclude<MeState, { kind: "misconfigured" }>> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const signal = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.cookie) headers["cookie"] = options.cookie;

  let response: Response;
  let body: string;
  try {
    response = await fetchImpl(`${options.origin}${ME_PATH}`, {
      method: "GET",
      headers,
      redirect: "manual",
      // Who is signed in must never come from a cache.
      cache: "no-store",
      signal,
    });
    // Inside the try: the connection can drop or time out while the body is still arriving.
    body = await response.text();
  } catch {
    return { kind: "unreachable", reason: signal.aborted ? "timeout" : "network" };
  }

  const { status } = response;
  if (status >= 300 && status < 400) return { kind: "unexpected_redirect", status };

  if (status === 401 || status === 403) {
    return { kind: "rejected", status, code: readCode(body) };
  }

  if (status !== 200) return { kind: "unexpected_status", status };

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { kind: "invalid_response", status, reason: "not_json" };
  }
  const user = MeSchema.safeParse(json);
  if (!user.success) return { kind: "invalid_response", status, reason: "wrong_shape" };
  return { kind: "signed_in", user: user.data };
}

function readCode(body: string): string | null {
  try {
    const denied = DeniedSchema.safeParse(JSON.parse(body));
    return denied.success ? denied.data.code : null;
  } catch {
    return null;
  }
}

/** The page's one call: validates the configuration, then asks the API. */
export async function loadMe(
  apiInternalUrl: string | undefined,
  cookie: string | null,
  options: Pick<FetchMeOptions, "fetchImpl" | "timeoutMs"> = {},
): Promise<MeState> {
  const origin = parseApiOrigin(apiInternalUrl);
  if (!origin.ok) return { kind: "misconfigured", message: origin.message };
  return fetchMe({ origin: origin.origin, cookie, ...options });
}
