// Spike 3B (T0b.2): the Better Auth instance. A factory, so nothing here reads the environment or
// opens a connection by itself: the caller passes the Prisma client, the secret and the public URL.
import { prismaAdapter } from "@better-auth/prisma-adapter";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import { ACCOUNT_DEACTIVATED, ACCOUNT_DEACTIVATED_MESSAGE } from "./access.js";
import type { PrismaClient } from "./generated/prisma/client.js";

export type CreateAuthOptions = {
  readonly prisma: PrismaClient;
  /** At least 32 characters (see env.ts). */
  readonly secret: string;
  /** The public origin the browser sees (single origin, ADR 0013). No path. */
  readonly baseURL: string;
  /** Where the library's routes live. Defaults to `/api/auth`, the contract's path (3C measured that it can move). */
  readonly basePath?: string;
  /** Turns the public sign-up route off. Users are created by an admin in this product (BACKEND_CONTRACT.md 3). */
  readonly disableSignUp?: boolean;
  /** Better Auth's own limiter, which is OFF by default here (3C, RESULT.md). Only a test of that limiter sets it. */
  readonly rateLimit?: BetterAuthOptions["rateLimit"];
  /**
   * 3F (scenario 9). `true` makes the session cookie `Secure` (and renames it, see `sessionCookieName`)
   * whatever the base URL says. Left out, the library decides from the base URL alone: `https://`
   * gives a Secure cookie, `http://` does not, and it ignores `X-Forwarded-Proto` and NODE_ENV (RESULT.md,
   * 3F). T1.1 should pass `true` in production, so a base URL mistyped as http cannot quietly downgrade
   * the cookie. `false` on an https origin removes `Secure`: never set it there.
   */
  readonly secureCookies?: boolean;
};

export const DEFAULT_BASE_PATH = "/api/auth";

/** Fails closed like the checks below: a path that is not absolute or ends in a slash never matches a route. */
export function assertBasePath(basePath: string): void {
  if (!/^\/[A-Za-z0-9._~\-/]*[A-Za-z0-9._~-]$/.test(basePath) || basePath.includes("//")) {
    throw new Error("The auth base path must start with / and must not end with /.");
  }
}

/** The library's cookie name, before the `__Secure-` prefix it adds to every cookie it marks Secure. */
const SESSION_COOKIE_BASE_NAME = "better-auth.session_token";

/**
 * The name of the session cookie as the browser sees it. Behind TLS it is `__Secure-better-auth.session_token`,
 * not `better-auth.session_token`: the library renames every cookie it marks Secure (measured, RESULT.md
 * 3F). Anything that reads the cookie by name (a test, a log filter, a proxy rule) must use this.
 */
export function sessionCookieName(secure: boolean): string {
  return secure ? `__Secure-${SESSION_COOKIE_BASE_NAME}` : SESSION_COOKIE_BASE_NAME;
}

/** The library's `advanced` block for the options above. Empty unless `secureCookies` is set. */
export function advancedOptions(
  options: Pick<CreateAuthOptions, "secureCookies">,
): NonNullable<BetterAuthOptions["advanced"]> {
  return options.secureCookies === undefined ? {} : { useSecureCookies: options.secureCookies };
}

/** Shortest secret accepted. Better Auth signs every session cookie with it. */
export const SECRET_MIN_LENGTH = 32;

/**
 * Fails closed at startup, like the 3A webhook plugin: a short secret or a base URL with a path
 * would only show up later as a cookie that does not verify or a redirect to the wrong place.
 * No message contains the secret.
 */
export function assertAuthOptions(options: Pick<CreateAuthOptions, "secret" | "baseURL">): void {
  if (options.secret.length < SECRET_MIN_LENGTH) {
    throw new Error(`The auth secret must be at least ${SECRET_MIN_LENGTH} characters long.`);
  }
  let url: URL;
  try {
    url = new URL(options.baseURL);
  } catch {
    throw new Error("The auth base URL is not a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("The auth base URL must start with http:// or https://.");
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new Error("The auth base URL must be an origin only: no path, query or fragment.");
  }
}

export function createAuth(options: CreateAuthOptions) {
  assertAuthOptions(options);
  const basePath = options.basePath ?? DEFAULT_BASE_PATH;
  assertBasePath(basePath);
  return betterAuth({
    secret: options.secret,
    baseURL: options.baseURL,
    basePath,
    database: prismaAdapter(options.prisma, { provider: "postgresql" }),
    emailAndPassword: { enabled: true, disableSignUp: options.disableSignUp ?? false },
    // Off unless a test asks for it: the limit is `@fastify/rate-limit` in rate-limit.ts, not this one.
    rateLimit: options.rateLimit ?? { enabled: false },
    advanced: advancedOptions(options),
    user: {
      additionalFields: {
        role: { type: "string", required: true, defaultValue: "VIEWER", input: false },
        isActive: { type: "boolean", required: true, defaultValue: true, input: false },
      },
    },
    databaseHooks: {
      session: {
        create: {
          // Runs after the password has been checked, so an unknown email and a wrong password still
          // answer 401 and only someone who knows the password learns the account is off.
          before: async (session) => {
            const user = await options.prisma.user.findUnique({
              where: { id: session.userId },
              select: { isActive: true },
            });
            if (user?.isActive === false) {
              throw new APIError("FORBIDDEN", {
                code: ACCOUNT_DEACTIVATED,
                message: ACCOUNT_DEACTIVATED_MESSAGE,
              });
            }
          },
        },
      },
    },
    // No `session.cookieCache`: with it, a signed-out cookie keeps working until the cache
    // expires, which would defeat "logout invalidates server-side" (RESULT.md, finding 3).
  });
}

export type Auth = ReturnType<typeof createAuth>;
