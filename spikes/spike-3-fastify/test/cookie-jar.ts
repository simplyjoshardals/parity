// Spike 3D (T0b.4) test helper. The stack test has no browser, so it needs the two things a browser does
// with cookies: remember what `Set-Cookie` said (and forget what it cleared), and send everything back.
// It also reads the attributes, because scenario 4 asks whether the cookie is first-party: that is a
// statement about `Domain`, `Path`, `HttpOnly` and `SameSite`, not about whether a request worked.
//
// The jar serves ONE origin, so it keys cookies by name only. That is enough here and it is not a
// general cookie jar (no Domain or Path matching, no Secure filtering).

export type SameSite = "Strict" | "Lax" | "None";

export type SetCookie = {
  readonly name: string;
  readonly value: string;
  /** `null` means the attribute was absent. For `domain` that means a host-only cookie: first-party. */
  readonly domain: string | null;
  readonly path: string | null;
  readonly httpOnly: boolean;
  readonly secure: boolean;
  readonly sameSite: SameSite | null;
  readonly maxAge: number | null;
  readonly expires: Date | null;
};

function parseSameSite(value: string): SameSite | null {
  switch (value.toLowerCase()) {
    case "strict":
      return "Strict";
    case "lax":
      return "Lax";
    case "none":
      return "None";
    default:
      return null;
  }
}

/** Returns `null` for a header that is not a cookie (no name, no `=`). */
export function parseSetCookie(header: string): SetCookie | null {
  const [pair = "", ...attributes] = header.split(";");
  const equals = pair.indexOf("=");
  const name = equals === -1 ? "" : pair.slice(0, equals).trim();
  if (name === "") return null;

  let domain: string | null = null;
  let path: string | null = null;
  let httpOnly = false;
  let secure = false;
  let sameSite: SameSite | null = null;
  let maxAge: number | null = null;
  let expires: Date | null = null;

  for (const attribute of attributes) {
    const at = attribute.indexOf("=");
    const key = (at === -1 ? attribute : attribute.slice(0, at)).trim().toLowerCase();
    const value = at === -1 ? "" : attribute.slice(at + 1).trim();
    switch (key) {
      case "domain":
        domain = value;
        break;
      case "path":
        path = value;
        break;
      case "httponly":
        httpOnly = true;
        break;
      case "secure":
        secure = true;
        break;
      case "samesite":
        sameSite = parseSameSite(value);
        break;
      case "max-age":
        maxAge = /^-?[0-9]+$/.test(value) ? Number(value) : null;
        break;
      case "expires": {
        const date = new Date(value);
        expires = Number.isNaN(date.getTime()) ? null : date;
        break;
      }
      default:
        break;
    }
  }

  return {
    name,
    value: pair.slice(equals + 1).trim(),
    domain,
    path,
    httpOnly,
    secure,
    sameSite,
    maxAge,
    expires,
  };
}

/**
 * Whether the server asked the browser to drop this cookie. `Max-Age` wins over `Expires`, as in the
 * RFC. An empty value with neither is also read as cleared: it is how Better Auth clears a cookie, and
 * how the 3B tests read it.
 */
export function isCleared(cookie: SetCookie, now: Date): boolean {
  if (cookie.maxAge !== null) return cookie.maxAge <= 0;
  if (cookie.expires !== null) return cookie.expires.getTime() <= now.getTime();
  return cookie.value === "";
}

export class CookieJar {
  readonly #cookies = new Map<string, string>();

  /** Applies every `Set-Cookie` of one response, in order, and returns what was parsed. */
  store(setCookieHeaders: readonly string[], now: Date = new Date()): readonly SetCookie[] {
    const parsed: SetCookie[] = [];
    for (const header of setCookieHeaders) {
      const cookie = parseSetCookie(header);
      if (cookie === null) continue;
      parsed.push(cookie);
      if (isCleared(cookie, now)) this.#cookies.delete(cookie.name);
      else this.#cookies.set(cookie.name, cookie.value);
    }
    return parsed;
  }

  get(name: string): string | undefined {
    return this.#cookies.get(name);
  }

  /** The `Cookie` request header: every cookie the jar holds, or `undefined` when it holds none. */
  header(): string | undefined {
    if (this.#cookies.size === 0) return undefined;
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }
}

/**
 * Changes the last character of one cookie's value, which breaks a signature without changing the
 * cookie's shape. Throws when the cookie is not in the header, so a test that expects to tamper with
 * a cookie fails loudly instead of sending an unchanged one.
 */
export function tamperCookie(cookieHeader: string, name: string): string {
  let found = false;
  const changed = cookieHeader.split("; ").map((pair) => {
    if (!pair.startsWith(`${name}=`) || pair.length === name.length + 1) return pair;
    found = true;
    const last = pair.slice(-1);
    return `${pair.slice(0, -1)}${last === "A" ? "B" : "A"}`;
  });
  if (!found) throw new Error(`no ${name} cookie to tamper with`);
  return changed.join("; ");
}
