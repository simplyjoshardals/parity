import { isIP } from "node:net";

// Spike 3F (T0b.6, scenario 9): which proxy the API believes. Fastify's `request.ip` follows the
// `trustProxy` option and nothing else, and the login limiter counts `request.ip` (rate-limit.ts).
// RESULT.md (3C) measured both ends: with it off, every caller behind Caddy shares Caddy's address;
// with `true`, a caller who rotates `X-Forwarded-For` escapes the limit. So the setting must NAME the
// proxy, by its address. A hop count is NOT offered: Fastify 5.12.8 turns a numeric `trustProxy` into
// "trust nothing" on purpose (lib/request.js, getTrustProxyFn: a count cannot validate the immediate
// peer), so `trustProxy: 1` behaves exactly like off and every caller would still share one address.
// 3F measured it (RESULT.md) and trust-proxy.test.ts pins it.
//
// A pure function: a string goes in and a typed result comes out. It reads no environment (the
// process that starts the API does, once), so the tests control every value. Fail closed: anything that
// would trust everyone, or that is not understood, is refused with a reason instead of being guessed.

/**
 * A range wider than this is not a proxy. It also catches `0.0.0.0/0` and `::/0`, which mean
 * "everyone". `/8` is the whole of 10.0.0.0/8 and `/7` the whole of fc00::/7, the widest private ranges.
 */
export const MIN_IPV4_PREFIX = 8;
export const MIN_IPV6_PREFIX = 7;

export type TrustProxy =
  | { readonly kind: "off" }
  /** Trust a connection only if it comes from one of these addresses or ranges (CIDR). */
  | { readonly kind: "addresses"; readonly addresses: readonly string[] };

export type TrustProxyProblem =
  "trusts_everyone" | "hop_count_unsupported" | "not_understood" | "not_an_address" | "empty_entry";

export type TrustProxyResult =
  | { readonly ok: true; readonly trust: TrustProxy }
  /** `position` is 1-based, the entry in a comma-separated list. The value itself is never echoed. */
  | { readonly ok: false; readonly problem: TrustProxyProblem; readonly position: number };

const OFF: TrustProxyResult = { ok: true, trust: { kind: "off" } };
const EVERYONE_WORDS = new Set(["true", "*", "all", "any", "yes", "on"]);
const DIGITS = /^\d+$/;
const PREFIX = /^\d{1,3}$/;

const refuse = (problem: TrustProxyProblem, position = 1): TrustProxyResult => ({
  ok: false,
  problem,
  position,
});

type EntryResult =
  | { readonly ok: true; readonly address: string }
  | { readonly ok: false; readonly problem: TrustProxyProblem };

function isUnspecified(address: string, version: 4 | 6): boolean {
  return version === 4 ? address === "0.0.0.0" : /^[0:]+$/.test(address) && address.includes(":");
}

function parseEntry(entry: string): EntryResult {
  if (entry === "") return { ok: false, problem: "empty_entry" };
  // A zone id (`fe80::1%eth0`) is not an address a peer can have on the wire.
  if (entry.includes("%")) return { ok: false, problem: "not_an_address" };
  if (EVERYONE_WORDS.has(entry.toLowerCase())) return { ok: false, problem: "trusts_everyone" };

  const slash = entry.indexOf("/");
  const address = slash === -1 ? entry : entry.slice(0, slash);
  const version = isIP(address);
  if (version !== 4 && version !== 6) return { ok: false, problem: "not_an_address" };
  if (isUnspecified(address, version)) return { ok: false, problem: "trusts_everyone" };

  if (slash !== -1) {
    const prefixText = entry.slice(slash + 1);
    if (!PREFIX.test(prefixText)) return { ok: false, problem: "not_an_address" };
    const prefix = Number(prefixText);
    if (prefix > (version === 4 ? 32 : 128)) return { ok: false, problem: "not_an_address" };
    if (prefix < (version === 4 ? MIN_IPV4_PREFIX : MIN_IPV6_PREFIX)) {
      return { ok: false, problem: "trusts_everyone" };
    }
  }
  return { ok: true, address: entry.toLowerCase() };
}

/**
 * Reads the `TRUST_PROXY` value.
 * - unset, blank or `off`: no proxy is trusted (the development default: `request.ip` is the peer).
 * - `172.16.0.0/12,10.0.0.5`: only a connection from these addresses or ranges is a proxy. A caller
 *   that reaches the API directly is just a caller, whatever `X-Forwarded-For` it sends.
 * Everything else is refused: `true`, `*` and any range wider than a proxy could be (it would trust
 * every caller), and a bare number (Fastify ignores a hop count, see the note at the top).
 */
export function parseTrustProxy(raw: string | undefined): TrustProxyResult {
  const text = raw?.trim() ?? "";
  if (text === "" || text.toLowerCase() === "off") return OFF;
  if (DIGITS.test(text)) return refuse("hop_count_unsupported");
  if (EVERYONE_WORDS.has(text.toLowerCase())) return refuse("trusts_everyone");

  const addresses: string[] = [];
  for (const [index, part] of text.split(",").entries()) {
    const entry = parseEntry(part.trim());
    if (!entry.ok) {
      // A lone word that is not an address (`false`, `nginx`, `-1`) is more likely the wrong kind of
      // value than a mistyped address, so say that.
      const lone = !/[,/:.]/.test(text);
      const problem = entry.problem === "not_an_address" && lone ? "not_understood" : entry.problem;
      return refuse(problem, index + 1);
    }
    if (!addresses.includes(entry.address)) addresses.push(entry.address);
  }
  return { ok: true, trust: { kind: "addresses", addresses } };
}

/** The value Fastify's `trustProxy` option takes. */
export function toFastifyTrustProxy(trust: TrustProxy): false | string[] {
  switch (trust.kind) {
    case "off":
      return false;
    case "addresses":
      return [...trust.addresses];
  }
}

export function describeTrustProxyProblem(
  problem: TrustProxyProblem,
  position: number,
  variable = "TRUST_PROXY",
): string {
  const where = position > 1 ? ` (entry ${position})` : "";
  switch (problem) {
    case "trusts_everyone":
      return `${variable}${where} would trust every caller. Name the proxy by its address, such as 172.16.0.0/12.`;
    case "hop_count_unsupported":
      return `${variable}${where} is a number, and Fastify ignores a hop count. List the proxy's addresses, or use off.`;
    case "not_understood":
      return `${variable}${where} is not understood. Use off, or a comma-separated list of addresses or ranges.`;
    case "not_an_address":
      return `${variable}${where} is not an IP address or CIDR range, such as 172.16.0.0/12.`;
    case "empty_entry":
      return `${variable}${where} has an empty entry. Check for a stray comma.`;
  }
}
