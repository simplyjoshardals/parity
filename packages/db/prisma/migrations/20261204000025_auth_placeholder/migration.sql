-- TEMPORARY: stand-in for the tables Better Auth generates (user, session, account, verification).
-- Migration 0003 and later foreign keys need a "user" table now. Spike 3 (Better Auth) replaces
-- this with the real generated schema through a follow-up migration. The first line between the
-- markers comes from the kit and says "test only": that is the kit's wording for its own use, and
-- shipping the same SQL here as a placeholder is deliberate (ADR 0004, decision D1).
-- db-kit test/00_stub_auth.sql, applied through Prisma (see docs/adr/0004-prisma-migrations-and-drift.md).
-- The SQL between the markers is that kit file, unchanged. Only the wrapper is added: this file
-- runs as recon_owner_login, so SET ROLE makes recon_owner own what it creates, and RESET ROLE
-- hands the session back before Prisma records the migration in _prisma_migrations.
SET ROLE recon_owner;
-- >>> db-kit begin
-- TEST ONLY: stands in for the tables Better Auth + Prisma generate.
CREATE TABLE "user" (
  id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE,
  "emailVerified" boolean NOT NULL DEFAULT false, image text,
  "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(),
  role text NOT NULL DEFAULT 'VIEWER', "isActive" boolean NOT NULL DEFAULT true);
CREATE TABLE session (id text PRIMARY KEY, "userId" text NOT NULL REFERENCES "user"(id), token text UNIQUE NOT NULL, "expiresAt" timestamptz NOT NULL);
CREATE TABLE account (id text PRIMARY KEY, "userId" text NOT NULL REFERENCES "user"(id), "providerId" text NOT NULL, "accountId" text NOT NULL, password text);
CREATE TABLE verification (id text PRIMARY KEY, identifier text NOT NULL, value text NOT NULL, "expiresAt" timestamptz NOT NULL);
-- <<< db-kit end
RESET ROLE;
