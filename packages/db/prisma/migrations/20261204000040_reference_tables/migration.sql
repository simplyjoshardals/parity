-- db-kit migrations/0004_reference_tables.sql, applied through Prisma (see docs/adr/0004-prisma-migrations-and-drift.md).
-- The SQL between the markers is that kit file, unchanged. Only the wrapper is added: this file
-- runs as recon_owner_login, so SET ROLE makes recon_owner own what it creates, and RESET ROLE
-- hands the session back before Prisma records the migration in _prisma_migrations.
SET ROLE recon_owner;
-- >>> db-kit begin
-- 0004: accounts, matching rule versions, matching runs.

CREATE TABLE source_account (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind          account_kind NOT NULL,
  name          text NOT NULL CHECK (length(btrim(name)) > 0),
  provider_code text,                                 -- 'paystack', 'flutterwave' (adapter key)
  bank_name     text,
  account_mask  text CHECK (account_mask IS NULL OR account_mask ~ '^[0-9]{2,6}$'),  -- last digits only, never a full number
  currency      char(3) NOT NULL DEFAULT 'NGN' CHECK (currency ~ '^[A-Z]{3}$'),
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, name),
  UNIQUE (id, kind),                                  -- target for the composite FK from source_record
  CHECK ((kind = 'provider') = (provider_code IS NOT NULL)),
  CHECK (kind = 'bank' OR bank_name IS NULL)
);

-- Immutable versions of the matching rules. Editing rules means inserting a new version.
CREATE TABLE matching_ruleset (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version            integer NOT NULL UNIQUE CHECK (version > 0),
  rules              jsonb NOT NULL,
  note               text,
  is_active          boolean NOT NULL DEFAULT false,
  created_by_user_id text REFERENCES "user"(id),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX matching_ruleset_one_active ON matching_ruleset (is_active) WHERE is_active;

CREATE TABLE matching_run (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope              jsonb NOT NULL,                  -- e.g. {"from":"2026-11-01","to":"2026-11-07","legs":["..."]}
  status             run_status NOT NULL DEFAULT 'queued',
  triggered_by       text NOT NULL DEFAULT 'system',  -- label, e.g. 'system:import-complete'
  triggered_by_user_id text REFERENCES "user"(id),
  ruleset_id         uuid REFERENCES matching_ruleset(id),
  counts             jsonb NOT NULL DEFAULT '{}',
  error              text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  started_at         timestamptz,
  finished_at        timestamptz,
  CHECK (finished_at IS NULL OR started_at IS NOT NULL)
);
-- <<< db-kit end
RESET ROLE;
