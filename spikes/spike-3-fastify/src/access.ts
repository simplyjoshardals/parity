// Spike 3C (T0b.3): who may call a route. A pure function: it takes what `auth.api.getSession` returned
// and answers with a typed result the route can turn into a response. It reads no database and no
// environment, so it is testable without either (test/access.test.ts).
//
// Why here and not in Better Auth: the admin plugin was measured and rejected (RESULT.md 3C): it adds a
// nullable `role` and a `banned` flag next to the project's CHECKed `role` and `isActive`. The project
// stores both as ordinary additional user fields (auth.ts) and enforces them itself, on every request.
//
// Enforcement is per request on purpose. A deactivated user's old cookie is still a valid session as
// far as Better Auth is concerned (measured), so `isActive` must be read from the session's user each
// time. That is only true while `session.cookieCache` is off (RESULT.md 3B, finding 3).

/** Low to high, the contract's order (BACKEND_CONTRACT.md 3): each role includes the ones before it. */
export const ROLES = ["VIEWER", "ANALYST", "ADMIN"] as const;
export type Role = (typeof ROLES)[number];

/** Problem codes from BACKEND_CONTRACT.md 1.1. The bare shape of the spike answers `{ code }`. */
export const UNAUTHENTICATED = "UNAUTHENTICATED";
export const FORBIDDEN = "FORBIDDEN";
export const ACCOUNT_DEACTIVATED = "ACCOUNT_DEACTIVATED";
export const ACCOUNT_DEACTIVATED_MESSAGE = "This account has been turned off.";

export type AccessDeniedCode =
  typeof UNAUTHENTICATED | typeof FORBIDDEN | typeof ACCOUNT_DEACTIVATED;

export type Actor = {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
};

export type AccessResult =
  | { readonly ok: true; readonly actor: Actor }
  | { readonly ok: false; readonly status: 401 | 403; readonly code: AccessDeniedCode };

/** The part of Better Auth's session that this function reads. `role` and `isActive` arrive as unknown on purpose. */
export type SessionUser = {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role?: unknown;
  readonly isActive?: unknown;
};

export function parseRole(value: unknown): Role | undefined {
  return ROLES.find((role) => role === value);
}

/** `minimum` follows the contract's reading: a role includes the roles below it. */
export function hasAtLeast(role: Role, minimum: Role): boolean {
  return ROLES.indexOf(role) >= ROLES.indexOf(minimum);
}

/**
 * Fails closed. No session is 401. A user that is not exactly `isActive === true` is 403
 * ACCOUNT_DEACTIVATED (a missing or non-boolean value counts as off, so a misconfigured field can
 * never let anyone in). A role that is not one of the three is 403 FORBIDDEN: the database CHECK
 * (migration 0003) makes that impossible, and this is the second line.
 */
export function authorize(
  session: { readonly user: SessionUser } | null | undefined,
  minimum?: Role,
): AccessResult {
  if (!session) return { ok: false, status: 401, code: UNAUTHENTICATED };
  const { user } = session;
  if (user.isActive !== true) return { ok: false, status: 403, code: ACCOUNT_DEACTIVATED };
  const role = parseRole(user.role);
  if (role === undefined) return { ok: false, status: 403, code: FORBIDDEN };
  if (minimum !== undefined && !hasAtLeast(role, minimum)) {
    return { ok: false, status: 403, code: FORBIDDEN };
  }
  return { ok: true, actor: { id: user.id, name: user.name, email: user.email, role } };
}
