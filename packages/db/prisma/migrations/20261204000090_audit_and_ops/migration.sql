-- db-kit migrations/0009_audit_and_ops.sql, applied through Prisma (see docs/adr/0004-prisma-migrations-and-drift.md).
-- The SQL between the markers is that kit file, unchanged. Only the wrapper is added: this file
-- runs as recon_owner_login, so SET ROLE makes recon_owner own what it creates, and RESET ROLE
-- hands the session back before Prisma records the migration in _prisma_migrations.
SET ROLE recon_owner;
-- >>> db-kit begin
-- 0009: audit trail and operational tables.

CREATE TABLE audit_log (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  txid           bigint NOT NULL DEFAULT txid_current(),        -- ties the row to the transaction that wrote it
  actor_type     audit_actor_type NOT NULL,
  actor_user_id  text,                                          -- deliberately NO foreign key: history must outlive users
  actor_label    text NOT NULL,                                 -- e.g. the user's email at the time, or 'worker:matching'
  action         text NOT NULL CHECK (action ~ '^[a-z_]+(\.[a-z_]+)+$'),   -- e.g. 'match.applied'
  entity_type    text NOT NULL,
  entity_id      text NOT NULL,
  before         jsonb,
  after          jsonb,
  reason         text,
  correlation_id text,
  metadata       jsonb NOT NULL DEFAULT '{}',
  CHECK (actor_type <> 'user' OR actor_user_id IS NOT NULL)
);

-- Effects of a job that must happen at most once (handlers are at-least-once).
CREATE TABLE idempotency_key (
  scope      text NOT NULL,
  key        text NOT NULL,
  result     jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, key)
);

-- Simulator-only: makes the next N jobs of a type fail or slow down. Never read when SIMULATOR_ENABLED is false.
CREATE TABLE fault_injection (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_name           text NOT NULL,
  mode               fault_mode NOT NULL,
  remaining          integer NOT NULL CHECK (remaining >= 0),
  delay_ms           integer CHECK (delay_ms IS NULL OR delay_ms BETWEEN 1 AND 60000),
  created_by_user_id text NOT NULL REFERENCES "user"(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL,
  CHECK (mode <> 'delay' OR delay_ms IS NOT NULL)
);

CREATE TABLE simulator_run (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scenario           text NOT NULL,
  seed               bigint NOT NULL,
  params             jsonb NOT NULL DEFAULT '{}',
  status             run_status NOT NULL DEFAULT 'queued',
  started_by_user_id text REFERENCES "user"(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  finished_at        timestamptz
);
-- <<< db-kit end
RESET ROLE;
