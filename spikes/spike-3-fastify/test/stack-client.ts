// Spike 3D (T0b.4) test helper: what a browser does on one origin, without a browser.
//   - It keeps cookies in a jar and sends them back on every request (unless a test says otherwise).
//   - It does NOT follow redirects, so a 307 from Next shows up as a 307. Scenario 5 is about the API
//     answering 401 itself, and a client that followed redirects would hide the difference.
//   - It sends `Origin` on a POST, as a browser does on the single origin.
//   - It records every response, so the test can ask "did ANY response carry a CORS header?".
// What it cannot show is a real browser's behaviour (preflight, cookie UI, the console). The manual
// steps in docs/SETUP.md ("3D") cover those, and RESULT.md says which claims rest on them.
import { CookieJar, type SetCookie } from "./cookie-jar.js";

export type BrowserResponse = {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
  readonly setCookies: readonly SetCookie[];
};

export type BrowserRequestOptions = {
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * `undefined`: send what the jar holds, and let the response change the jar (a browser's way).
   * `null`: send no cookie. A string: send exactly that. In the last two cases the jar is left
   * alone, so a probe cannot disturb the signed-in session the other tests share.
   */
  readonly cookie?: string | null;
};

export type Browser = {
  readonly origin: string;
  readonly jar: CookieJar;
  /** Every response so far, oldest first. */
  seen(): readonly BrowserResponse[];
  get(path: string, options?: BrowserRequestOptions): Promise<BrowserResponse>;
  post(path: string, json: unknown, options?: BrowserRequestOptions): Promise<BrowserResponse>;
  request(
    method: string,
    path: string,
    body: unknown,
    options?: BrowserRequestOptions,
  ): Promise<BrowserResponse>;
};

export function createBrowser(origin: string, fetchImpl: typeof fetch = fetch): Browser {
  const jar = new CookieJar();
  const responses: BrowserResponse[] = [];

  async function request(
    method: string,
    path: string,
    body: unknown,
    options: BrowserRequestOptions = {},
  ): Promise<BrowserResponse> {
    if (!path.startsWith("/")) throw new Error(`a path starts with /, got ${path}`);

    const headers = new Headers({ accept: "*/*" });
    if (method !== "GET" && method !== "HEAD") headers.set("origin", origin);
    if (body !== undefined) headers.set("content-type", "application/json");
    for (const [name, value] of Object.entries(options.headers ?? {})) headers.set(name, value);

    const cookie = options.cookie === undefined ? jar.header() : options.cookie;
    if (cookie) headers.set("cookie", cookie);

    const response = await fetchImpl(`${origin}${path}`, {
      method,
      headers,
      redirect: "manual",
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    const setCookies =
      options.cookie === undefined ? jar.store(response.headers.getSetCookie()) : [];
    const seen: BrowserResponse = {
      status: response.status,
      headers: response.headers,
      text,
      setCookies,
    };
    responses.push(seen);
    return seen;
  }

  return {
    origin,
    jar,
    seen: () => [...responses],
    get: (path, options) => request("GET", path, undefined, options),
    post: (path, json, options) => request("POST", path, json, options),
    request,
  };
}

/**
 * Reads the result element of the spike's Next page, `<section id="me-result" data-kind="...">`, into
 * its `data-*` attributes without the prefix: `{ kind: "rejected", status: "401", code: "..." }`.
 * `null` when the element is missing, which means the response was not the spike page at all (for
 * example a Next error page, or the API's JSON).
 */
export function readPageState(html: string): Readonly<Record<string, string>> | null {
  const element = /<section\b[^>]*\bid="me-result"[^>]*>/.exec(html);
  if (element === null) return null;
  const state: Record<string, string> = {};
  for (const match of element[0].matchAll(/\bdata-([a-z-]+)="([^"]*)"/g)) {
    const [, name, value] = match;
    if (name !== undefined && value !== undefined) state[name] = unescapeHtml(value);
  }
  return state;
}

function unescapeHtml(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}
