-- T0b.3 (Spike 3C, ADR 0016 part 3C): the real Better Auth tables, replacing the TEMPORARY placeholder
-- (20261204000025_auth_placeholder, the db-kit test stub). Project-authored, not a db-kit file: the kit
-- keeps its own stub for its standalone run, and this folder is not compared with any kit file.
--
-- It ALTERs the placeholder tables in place. It must not drop and recreate them: migrations 0004 to
-- 0013 hold foreign keys to "user"(id) and 0012 holds the grants, and a drop would silently lose both.
-- New columns need no new grant: recon_api has table-level privileges on session, account and
-- verification, and the column-level grants of recon_worker and recon_readonly on "user" are unchanged
-- ("user" gains no column: role and "isActive" were already in the stub).
--
-- Source: the schema Better Auth 1.7.30's own generator (the `auth` package) prints for this config,
-- with three deliberate differences, all recorded in RESULT.md (3C) and ADR 0016:
--   1. timestamptz, not timestamp(3): every other timestamp in this database is timestamptz.
--   2. updatedAt keeps DEFAULT now(): the db-kit suite inserts into "user" without it.
--   3. no ON DELETE CASCADE: users are deactivated, never deleted, the other foreign keys in the
--      schema are RESTRICT, and recon_api has no DELETE on "user".
-- Index and constraint names are the ones Prisma derives, so `prisma migrate diff` stays quiet.
SET ROLE recon_owner;

ALTER TABLE session
  ADD COLUMN "createdAt" timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN "updatedAt" timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN "ipAddress" text,
  ADD COLUMN "userAgent" text;

ALTER TABLE account
  ADD COLUMN "accessToken" text,
  ADD COLUMN "refreshToken" text,
  ADD COLUMN "idToken" text,
  ADD COLUMN "accessTokenExpiresAt" timestamptz,
  ADD COLUMN "refreshTokenExpiresAt" timestamptz,
  ADD COLUMN scope text,
  ADD COLUMN "createdAt" timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN "updatedAt" timestamptz NOT NULL DEFAULT now();

ALTER TABLE verification
  ADD COLUMN "createdAt" timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN "updatedAt" timestamptz NOT NULL DEFAULT now();

CREATE INDEX "session_userId_idx" ON session ("userId");
CREATE INDEX "account_userId_idx" ON account ("userId");
CREATE INDEX "verification_identifier_idx" ON verification (identifier);

RESET ROLE;
