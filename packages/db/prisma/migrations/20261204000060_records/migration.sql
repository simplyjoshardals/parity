-- db-kit migrations/0006_records.sql, applied through Prisma (see docs/adr/0004-prisma-migrations-and-drift.md).
-- The SQL between the markers is that kit file, unchanged. Only the wrapper is added: this file
-- runs as recon_owner_login, so SET ROLE makes recon_owner own what it creates, and RESET ROLE
-- hands the session back before Prisma records the migration in _prisma_migrations.
SET ROLE recon_owner;
-- >>> db-kit begin
-- 0006: the normalized, immutable facts that reconciliation matches against.
-- One table for all three sources keeps matching, exceptions and audit uniform.

CREATE TABLE source_record (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id              uuid NOT NULL,
  account_kind            account_kind NOT NULL,
  kind                    record_kind NOT NULL,
  direction               money_direction NOT NULL,
  external_id             text NOT NULL CHECK (length(btrim(external_id)) > 0),
  reference               text,                       -- merchant reference used for matching
  amount_minor            bigint NOT NULL CHECK (amount_minor > 0),   -- gross, always positive; direction carries the sign
  fee_minor               bigint NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  deduction_minor         bigint NOT NULL DEFAULT 0 CHECK (deduction_minor >= 0), -- refunds, chargebacks, stamp duty on a settlement
  net_minor               bigint NOT NULL CHECK (net_minor >= 0),     -- as reported by the source; NOT recomputed here
  currency                char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  occurred_at             timestamptz NOT NULL,       -- when the thing happened at its source
  value_date              date,                       -- settlement or bank value date
  due_date                date,                       -- when a settlement is expected to reach the bank
  natural_key             text NOT NULL,              -- deterministic dedupe key computed by the adapter
  origin                  ingestion_origin NOT NULL,
  import_batch_id         uuid REFERENCES import_batch(id),
  provider_transaction_id uuid UNIQUE REFERENCES provider_transaction(id),
  attrs                   jsonb NOT NULL DEFAULT '{}',-- provider-specific extras (channel, rrn, narration...)
  created_at              timestamptz NOT NULL DEFAULT now(),
  voided_at               timestamptz,                -- the only mutable columns: voiding an import
  voided_by_user_id       text REFERENCES "user"(id),
  void_reason             text,

  -- the record's account must exist AND be of the matching kind (declarative integrity)
  FOREIGN KEY (account_id, account_kind) REFERENCES source_account (id, kind),
  CHECK (
    (kind IN ('internal_payment', 'internal_refund') AND account_kind = 'internal') OR
    (kind IN ('provider_payment', 'provider_refund', 'provider_settlement') AND account_kind = 'provider') OR
    (kind IN ('bank_credit', 'bank_debit') AND account_kind = 'bank')
  ),
  CHECK (
    (kind IN ('internal_payment', 'provider_payment', 'provider_settlement', 'bank_credit') AND direction = 'inflow') OR
    (kind IN ('internal_refund', 'provider_refund', 'bank_debit') AND direction = 'outflow')
  ),
  CHECK (import_batch_id IS NOT NULL OR origin <> 'import'),
  CHECK ((voided_at IS NULL) = (voided_by_user_id IS NULL)),
  CHECK (voided_at IS NULL OR coalesce(length(btrim(void_reason)), 0) > 0),
  UNIQUE (account_id, kind, external_id),
  UNIQUE (account_id, natural_key)
);

CREATE TABLE import_row (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  batch_id         uuid NOT NULL REFERENCES import_batch(id) ON DELETE CASCADE,
  row_number       integer NOT NULL CHECK (row_number > 0),
  outcome          import_row_outcome NOT NULL,
  reason_code      text,
  raw              jsonb NOT NULL,
  source_record_id uuid REFERENCES source_record(id),
  UNIQUE (batch_id, row_number),
  CHECK ((outcome = 'accepted') = (source_record_id IS NOT NULL) OR outcome = 'duplicate'),
  CHECK (outcome = 'accepted' OR reason_code IS NOT NULL)
);
-- <<< db-kit end
RESET ROLE;
