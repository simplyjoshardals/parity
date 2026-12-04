-- db-kit migrations/0005_ingestion_tables.sql, applied through Prisma (see docs/adr/0004-prisma-migrations-and-drift.md).
-- The SQL between the markers is that kit file, unchanged. Only the wrapper is added: this file
-- runs as recon_owner_login, so SET ROLE makes recon_owner own what it creates, and RESET ROLE
-- hands the session back before Prisma records the migration in _prisma_migrations.
SET ROLE recon_owner;
-- >>> db-kit begin
-- 0005: file imports, webhook events, provider transaction projection.

CREATE TABLE import_batch (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          uuid NOT NULL REFERENCES source_account(id),
  file_name           text NOT NULL,
  format              text NOT NULL CHECK (format IN ('csv', 'json')),
  content_sha256      bytea NOT NULL CHECK (octet_length(content_sha256) = 32),
  byte_size           integer NOT NULL CHECK (byte_size > 0),
  mapping             jsonb NOT NULL DEFAULT '{}',
  status              import_status NOT NULL DEFAULT 'queued',
  total_rows          integer CHECK (total_rows IS NULL OR total_rows >= 0),
  accepted_rows       integer NOT NULL DEFAULT 0 CHECK (accepted_rows >= 0),
  rejected_rows       integer NOT NULL DEFAULT 0 CHECK (rejected_rows >= 0),
  duplicate_rows      integer NOT NULL DEFAULT 0 CHECK (duplicate_rows >= 0),
  error               text,
  created_by_user_id  text NOT NULL REFERENCES "user"(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  started_at          timestamptz,
  finished_at         timestamptz,
  voided_at           timestamptz,
  voided_by_user_id   text REFERENCES "user"(id),
  void_reason         text,
  CHECK ((status = 'voided') = (voided_at IS NOT NULL)),
  CHECK (voided_at IS NULL OR (voided_by_user_id IS NOT NULL AND coalesce(length(btrim(void_reason)), 0) > 0))
);
-- The same file cannot be imported twice into the same account unless the first import was voided.
CREATE UNIQUE INDEX import_batch_no_duplicate_file
  ON import_batch (account_id, content_sha256) WHERE status <> 'voided';

-- File bytes live apart from batch metadata so the API can write them but never read them back.
CREATE TABLE import_batch_file (
  batch_id uuid PRIMARY KEY REFERENCES import_batch(id) ON DELETE CASCADE,
  content  bytea NOT NULL
);

CREATE TABLE provider_event (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        uuid NOT NULL REFERENCES source_account(id),
  dedupe_key        text NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 512),
  event_type        text NOT NULL,
  external_event_id text,                             -- provider webhook id when the provider supplies one
  occurred_at       timestamptz,                      -- provider timestamp, when present in the payload
  received_at       timestamptz NOT NULL DEFAULT now(),
  payload           jsonb NOT NULL,
  headers           jsonb NOT NULL DEFAULT '{}',      -- allow-listed headers only; never the signature secret
  status            event_status NOT NULL DEFAULT 'received',
  attempts          integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  processed_at      timestamptz,
  last_error        text,
  correlation_id    text,
  UNIQUE (account_id, dedupe_key)                     -- the idempotency guarantee for webhook delivery
);

-- Raw bytes exactly as received (needed to re-verify signatures and to replay). Restricted table.
CREATE TABLE provider_event_raw (
  event_id         uuid PRIMARY KEY REFERENCES provider_event(id) ON DELETE CASCADE,
  raw_body         bytea NOT NULL,
  signature_scheme text NOT NULL
);

-- Current state of a provider charge or refund, derived by folding events (order-tolerant).
CREATE TABLE provider_transaction (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     uuid NOT NULL REFERENCES source_account(id),
  kind           provider_txn_kind NOT NULL,
  provider_ref   text NOT NULL,                       -- provider's own id for this charge or refund
  reference      text,                                -- merchant reference (Paystack reference / Flutterwave tx_ref)
  parent_id      uuid REFERENCES provider_transaction(id),
  parent_ref     text,                                -- parent's provider_ref when the parent has not arrived yet
  amount_minor   bigint NOT NULL CHECK (amount_minor > 0),
  fee_minor      bigint NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  currency       char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status         txn_status NOT NULL,
  provider_status text,                               -- the provider's own status word, kept verbatim
  occurred_at    timestamptz,
  last_event_id  uuid REFERENCES provider_event(id),
  last_event_at  timestamptz,
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, kind, provider_ref),
  CHECK (kind = 'refund' OR (parent_id IS NULL AND parent_ref IS NULL))
);
-- <<< db-kit end
RESET ROLE;
