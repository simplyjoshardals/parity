-- db-kit migrations/0008_exceptions.sql, applied through Prisma (see docs/adr/0004-prisma-migrations-and-drift.md).
-- The SQL between the markers is that kit file, unchanged. Only the wrapper is added: this file
-- runs as recon_owner_login, so SET ROLE makes recon_owner own what it creates, and RESET ROLE
-- hands the session back before Prisma records the migration in _prisma_migrations.
SET ROLE recon_owner;
-- >>> db-kit begin
-- 0008: exceptions, evidence, comments, adjustments.

CREATE TABLE exception (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dedupe_key           text NOT NULL,                           -- deterministic: category + leg + the records or match involved
  category             exception_category NOT NULL,
  status               exception_status NOT NULL DEFAULT 'open',
  leg                  match_leg,
  currency             char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  difference_minor     bigint,                                  -- signed, actual minus expected, when meaningful
  summary              text NOT NULL CHECK (length(btrim(summary)) > 0),
  priority             smallint NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 4),   -- 1 = most urgent
  match_id             uuid REFERENCES match(id),
  run_id               uuid REFERENCES matching_run(id),
  detected_by          text NOT NULL,
  detected_at          timestamptz NOT NULL DEFAULT now(),
  assigned_to_user_id  text REFERENCES "user"(id),
  assigned_by_user_id  text REFERENCES "user"(id),
  assigned_at          timestamptz,
  due_at               timestamptz,
  resolution_type      resolution_type,
  resolution_note      text,
  resolved_by_user_id  text REFERENCES "user"(id),
  resolved_at          timestamptz,
  reopened_count       integer NOT NULL DEFAULT 0 CHECK (reopened_count >= 0),
  version              integer NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('assigned', 'in_progress', 'pending_approval') OR assigned_to_user_id IS NOT NULL),
  CHECK ((status = 'resolved') = (resolved_at IS NOT NULL)),
  CHECK (status <> 'resolved' OR resolution_type IS NOT NULL),
  CHECK (status <> 'resolved' OR resolution_type = 'auto_resolved'
         OR (coalesce(length(btrim(resolution_note)), 0) > 0 AND resolved_by_user_id IS NOT NULL))
);
-- One OPEN exception per dedupe key. After resolution (or an unreconcile) a new one may be raised.
CREATE UNIQUE INDEX exception_one_open_per_key ON exception (dedupe_key) WHERE status <> 'resolved';

CREATE TABLE exception_record (
  exception_id     uuid NOT NULL REFERENCES exception(id) ON DELETE CASCADE,
  source_record_id uuid NOT NULL REFERENCES source_record(id),
  role             text NOT NULL DEFAULT 'evidence',
  PRIMARY KEY (exception_id, source_record_id)
);

CREATE TABLE exception_comment (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exception_id   uuid NOT NULL REFERENCES exception(id),
  author_user_id text NOT NULL REFERENCES "user"(id),
  body           text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE adjustment (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exception_id        uuid NOT NULL REFERENCES exception(id),
  match_id            uuid REFERENCES match(id),
  type                adjustment_type NOT NULL,
  amount_minor        bigint NOT NULL CHECK (amount_minor <> 0),   -- signed
  currency            char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reason              text NOT NULL CHECK (length(btrim(reason)) > 0),
  status              adjustment_status NOT NULL DEFAULT 'applied',
  requires_approval   boolean NOT NULL DEFAULT false,
  created_by_user_id  text NOT NULL REFERENCES "user"(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  approved_by_user_id text REFERENCES "user"(id),
  approved_at         timestamptz,
  reversed_by_user_id text REFERENCES "user"(id),
  reversed_at         timestamptz,
  version             integer NOT NULL DEFAULT 1,
  CHECK (approved_by_user_id IS NULL OR approved_by_user_id IS DISTINCT FROM created_by_user_id),
  CHECK (NOT requires_approval OR status NOT IN ('applied', 'reversed') OR approved_by_user_id IS NOT NULL),
  CHECK ((status = 'reversed') = (reversed_at IS NOT NULL))
);
-- <<< db-kit end
RESET ROLE;
