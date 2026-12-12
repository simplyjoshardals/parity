// Spike 3B (T0b.2): the Better Auth instance. A factory, so nothing here reads the environment or
// opens a connection by itself: the caller passes the Prisma client, the secret and the public URL.
import { prismaAdapter } from "@better-auth/prisma-adapter";
import { betterAuth } from "better-auth";
import type { PrismaClient } from "./generated/prisma/client.js";

export type CreateAuthOptions = {
  readonly prisma: PrismaClient;
  /** At least 32 characters (see env.ts). */
  readonly secret: string;
  /** The public origin the browser sees (single origin, ADR 0013). No path. */
  readonly baseURL: string;
};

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
  return betterAuth({
    secret: options.secret,
    baseURL: options.baseURL,
    database: prismaAdapter(options.prisma, { provider: "postgresql" }),
    emailAndPassword: { enabled: true },
    // No `session.cookieCache`: with it, a signed-out cookie keeps working until the cache
    // expires, which would defeat "logout invalidates server-side" (RESULT.md, finding 3).
  });
}

export type Auth = ReturnType<typeof createAuth>;
