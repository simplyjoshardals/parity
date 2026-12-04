-- db-kit migrations/0013_ui_contract.sql, applied through Prisma (see docs/adr/0004-prisma-migrations-and-drift.md).
-- The SQL between the markers is that kit file, unchanged. Only the wrapper is added: this file
-- runs as recon_owner_login, so SET ROLE makes recon_owner own what it creates, and RESET ROLE
-- hands the session back before Prisma records the migration in _prisma_migrations.
SET ROLE recon_owner;
-- >>> db-kit begin
-- 0013: additions the UI contract needs (found while designing the screens in Prompt 4).
-- Run as recon_owner after 0012.

-- (a) Human-readable reference numbers: the UI shows EXC-0007, MTH-0123, IMP-0004 instead of uuids.
--     The uuid stays the primary key; the number is for people and never changes.
ALTER TABLE exception    ADD COLUMN number bigint GENERATED ALWAYS AS IDENTITY;
ALTER TABLE match        ADD COLUMN number bigint GENERATED ALWAYS AS IDENTITY;
ALTER TABLE import_batch ADD COLUMN number bigint GENERATED ALWAYS AS IDENTITY;
ALTER TABLE exception    ADD CONSTRAINT exception_number_key    UNIQUE (number);
ALTER TABLE match        ADD CONSTRAINT match_number_key        UNIQUE (number);
ALTER TABLE import_batch ADD CONSTRAINT import_batch_number_key UNIQUE (number);

-- (b) Settlement sync health: "last successful sync" on the dashboard and the ops screen.
--     Only provider accounts can have one (declarative, through the composite foreign key).
CREATE TABLE provider_sync_state (
  account_id           uuid PRIMARY KEY,
  account_kind         account_kind NOT NULL DEFAULT 'provider' CHECK (account_kind = 'provider'),
  last_attempt_at      timestamptz,
  last_success_at      timestamptz,
  last_error           text,
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  cursor               jsonb NOT NULL DEFAULT '{}',    -- what the sync has already seen (for incremental pulls)
  updated_at           timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (account_id, account_kind) REFERENCES source_account (id, kind),
  CHECK (last_success_at IS NULL OR last_attempt_at IS NOT NULL)
);

-- (c) Worker liveness: the worker writes a row every ~10 seconds. "Worker down" = no recent row.
CREATE TABLE worker_heartbeat (
  worker_id     text PRIMARY KEY CHECK (length(btrim(worker_id)) > 0),
  started_at    timestamptz NOT NULL,
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  version       text,
  details       jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX worker_heartbeat_recent ON worker_heartbeat (last_seen_at DESC);

-- grants: the API reads health, only the worker writes it
GRANT SELECT                         ON provider_sync_state, worker_heartbeat TO recon_api, recon_readonly;
GRANT SELECT, INSERT, UPDATE         ON provider_sync_state                   TO recon_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON worker_heartbeat                      TO recon_worker;   -- DELETE prunes dead workers
-- <<< db-kit end
RESET ROLE;
