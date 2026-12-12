// Test-only helpers shared by the 3C database tests.
import type { LightMyRequestResponse } from "fastify";

export const SESSION_COOKIE = "better-auth.session_token";

/**
 * What a browser sends back after this response: EVERY cookie it was given, as one Cookie header,
 * minus the ones the response cleared. Throws if there is no session cookie, so a test that expects
 * one fails loudly instead of sending an empty header.
 */
export function browserCookies(response: LightMyRequestResponse): string {
  const raw = [response.headers["set-cookie"]]
    .flat()
    .filter((value): value is string => typeof value === "string");
  const pairs = raw
    .map((cookie) => cookie.split(";")[0] ?? "")
    .filter((pair) => !pair.endsWith("="));
  if (!pairs.some((pair) => pair.startsWith(`${SESSION_COOKIE}=`))) {
    throw new Error(`no ${SESSION_COOKIE} in: ${JSON.stringify(raw)}`);
  }
  return pairs.join("; ");
}

export function hasSessionCookie(response: LightMyRequestResponse): boolean {
  return [response.headers["set-cookie"]]
    .flat()
    .some((value) => typeof value === "string" && value.startsWith(`${SESSION_COOKIE}=`));
}
