import { devRoutesEnabled } from "../../dev";
import { SCENARIO_HEADER, SCENARIO_PARAM } from "../mode";

// A header value must be printable ASCII. Anything else is replaced, because `Headers.set` throws
// on a newline and the proxy must never turn a typo into a 500 for the whole site.
const SAFE_VALUE = /^[\x20-\x7e]{0,64}$/;
const UNREADABLE = "(unreadable)";

/**
 * The request headers `proxy.ts` should send on, or null when mock mode is off and nothing changes.
 * Copies `?scenario=` into the header the server API client reads. It does not judge the value:
 * `serverApi` does, so a typo gets an error that names it. A header the browser sent itself is
 * always dropped first, so only the URL can pick a scenario. Takes values, not process.env.
 */
export function mockRequestHeaders(input: {
  readonly apiMode: string | undefined;
  readonly nodeEnv: string | undefined;
  readonly url: URL;
  readonly headers: Headers;
}): Headers | null {
  // Same allow-list as parseApiMode, but it never throws: a wrong API_MODE is reported by
  // serverApi on the page, not here.
  if (input.apiMode !== "mock" || !devRoutesEnabled(input.nodeEnv)) return null;

  const headers = new Headers(input.headers);
  headers.delete(SCENARIO_HEADER);
  const value = input.url.searchParams.get(SCENARIO_PARAM);
  if (value !== null) headers.set(SCENARIO_HEADER, SAFE_VALUE.test(value) ? value : UNREADABLE);
  return headers;
}
