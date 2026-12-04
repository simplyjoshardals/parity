-- TEST ONLY: stands in for the tables Better Auth + Prisma generate.
CREATE TABLE "user" (
  id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE,
  "emailVerified" boolean NOT NULL DEFAULT false, image text,
  "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(),
  role text NOT NULL DEFAULT 'VIEWER', "isActive" boolean NOT NULL DEFAULT true);
CREATE TABLE session (id text PRIMARY KEY, "userId" text NOT NULL REFERENCES "user"(id), token text UNIQUE NOT NULL, "expiresAt" timestamptz NOT NULL);
CREATE TABLE account (id text PRIMARY KEY, "userId" text NOT NULL REFERENCES "user"(id), "providerId" text NOT NULL, "accountId" text NOT NULL, password text);
CREATE TABLE verification (id text PRIMARY KEY, identifier text NOT NULL, value text NOT NULL, "expiresAt" timestamptz NOT NULL);
