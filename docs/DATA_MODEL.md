# DATA_MODEL.md: Financial Operations & Reconciliation Platform

Status: Draft v1 (Prompt 3 output). Inputs: REQUIREMENTS.md, ARCHITECTURE.md v2.1. Next: Prompt 4 (frontend audit and design direction).

## How this was verified

The schema in this document is not just written, it was **executed**. Every migration below was applied, in order, to a real PostgreSQL 16.15 instance as a dedicated owner role. The seed loaded, and a test suite of **84 checks passed** (integrity rules, append-only audit, row level security, role privileges, and a 20-writer race). The suite lives in the `db-kit` folder next to this file.

What that does **not** prove:

- It ran on PostgreSQL 16, not the 17 or newer recommended in ARCHITECTURE.md. It has since passed 84 of 84 on PostgreSQL 17, built through Prisma migrations (T0.4, 4 Dec 2026).
- The Better Auth tables were **stubbed** (`user`, `session`, `account`, `verification`) with the column names I expect Better Auth to generate. Checked in Spike 3C (T0b.3) against the generator's own output: `user` matched, and `session`, `account` and `verification` lacked columns that migration `20261204000140_auth_real_tables` now adds (section 8.1 and section 10).
- Prisma was not involved in this original run. How Prisma 7 handles the custom SQL parts was verified later, in T0.4 (section 8.2).
- Query timings are indicative, from a sandbox, not benchmarks.

Four things the tests caught in my own first draft are listed in section 12. They are worth reading because they are the failure modes this design is meant to prevent.

## 1. Design decisions in one page

1. **One table of immutable facts.** Internal, provider and bank records all live in `source_record`. They are never updated, except to void a bad import. Matching state is not stored on the record. It is derived from `match_item`, so there is no status column to drift out of sync.
2. **Three legs, one rule.** A match belongs to one of three legs (internal to provider, provider payments to settlement, settlement to bank). A record may be in **at most one active match per leg**. That rule is a database index, not application code: `UNIQUE (source_record_id, leg) WHERE is_active`.
3. **Why the leg is in the key.** My first idea was a unique index on `source_record_id` alone. That is wrong, because a provider payment legitimately appears in leg 1 (against the internal order) and in leg 2 (inside a settlement). The test fixtures caught this on paper before any code existed.
4. **Matches are structure plus a one-way status.** Once created, a match cannot be edited. It can only go from `active` to `reversed`, and a reversed match can never be reactivated (a new match is created instead). Reversal flips `is_active` on its items through a trigger, which frees the records.
5. **Audit is enforced, not requested.** `audit_log` is append-only for everyone, including the owner. On top of that, a deferred constraint trigger makes any change to `match`, `exception` or `adjustment` fail at COMMIT unless an audit row for that entity was written **in the same transaction**.
6. **Least privilege by database role, not only by app role.** Three runtime roles (`recon_api`, `recon_worker`, `recon_readonly`) plus a migration-only owner. The API can write raw webhook bodies and uploaded files but cannot read them back. Nobody at runtime can update `match_item` or touch `audit_log` history.
7. **Row level security is used once, deliberately.** The API process can only create **internal** records. It cannot forge provider or bank facts. Role-based access (Viewer, Analyst, Admin) is enforced in the application layer, because the API is the only client and the business is a single tenant. Section 5.3 explains when that would change.
8. **Money is integer minor units.** `bigint` kobo plus a currency code. Amounts are always positive and `direction` carries the sign. Source-reported net amounts are stored as reported and never recomputed, so a provider's own arithmetic mistakes stay visible.
9. **Everything that can race is protected twice**: row locks in the application (ARCHITECTURE.md 3.8) and constraints in the database. The test suite proves the constraint alone is enough: 20 concurrent writers with no locking produced exactly one committed match and no orphans.

## 2. Entities and relationships

| Group | Table | Purpose |
| --- | --- | --- |
| Identity (Better Auth, generated) | `user`, `session`, `account`, `verification` | Users, sessions, credentials. We add `role` and `isActive` to `user`. |
| Reference | `source_account` | One row per internal system, provider account or bank account. |
| | `matching_ruleset` | Immutable, versioned matching rules. One is active. |
| | `matching_run` | One execution of the matcher: scope, counts, status. |
| Ingestion | `import_batch`, `import_batch_file`, `import_row` | Uploaded file, its bytes (restricted), and a per-row outcome. |
| | `provider_event`, `provider_event_raw` | Each verified webhook, deduplicated, and its raw bytes (restricted). |
| | `provider_transaction` | Current state of a provider charge or refund, folded from events. |
| Facts | `source_record` | Immutable normalized transactions from all three sources. |
| Matching | `match`, `match_item` | A pairing, and the records (with amounts and signs) inside it. |
| Exceptions | `exception`, `exception_record`, `exception_comment`, `adjustment` | Discrepancies, their evidence, discussion and financial adjustments. |
| Operations | `audit_log`, `idempotency_key`, `fault_injection`, `simulator_run` | Immutable history, once-only effects, simulator controls. |
| Health | `provider_sync_state`, `worker_heartbeat` | Last settlement sync per provider, and worker liveness (added in 0013). |

```mermaid
erDiagram
  source_account ||--o{ source_record : "owns"
  source_account ||--o{ provider_event : "receives"
  source_account ||--o{ provider_transaction : "has"
  source_account ||--o{ import_batch : "imports into"
  import_batch ||--o{ import_row : "reports"
  import_batch ||--o| import_batch_file : "stores bytes"
  import_batch ||--o{ source_record : "produced"
  provider_event ||--o| provider_event_raw : "raw body"
  provider_transaction ||--o| source_record : "becomes"
  provider_transaction ||--o{ provider_transaction : "refund of"
  matching_ruleset ||--o{ match : "applied"
  matching_run ||--o{ match : "created"
  match ||--|{ match_item : "contains"
  source_record ||--o{ match_item : "participates"
  match ||--o{ exception : "may raise"
  exception ||--o{ exception_record : "evidence"
  source_record ||--o{ exception_record : "evidence for"
  exception ||--o{ exception_comment : "discussion"
  exception ||--o{ adjustment : "resolved by"
  user ||--o{ exception : "assigned to"
  user ||--o{ match : "created by"
```

`audit_log` is deliberately absent from the diagram: it references entities by `(entity_type, entity_id)` text and has **no foreign keys**, so history survives deletions and user deactivation.

## 3. Conventions and semantics (the part the SQL cannot say)

**Amounts.** All money columns are `bigint` minor units (kobo). `amount_minor` is gross and always positive. `direction` is `inflow` or `outflow`. Fees and deductions are positive numbers that reduce the net.

**Net amounts are as reported.** `net_minor` is stored exactly as the source gave it. The domain layer, not a CHECK constraint, compares it with `amount - fee - deduction` and raises an exception if they disagree. A constraint would reject the row and hide the discrepancy.

**What each leg compares.**

| Leg | Left side | Right side | `expected_minor` | `actual_minor` |
| --- | --- | --- | --- | --- |
| `internal_to_provider` | internal records | provider records | sum of internal gross | sum of provider gross |
| `payments_to_settlement` | provider payments (sign +1, counted at **net**) and refunds (sign -1) | one `provider_settlement` | sum of `sign * allocated` on the left | settlement net |
| `settlement_to_bank` | one `provider_settlement` | one `bank_credit` | settlement net | bank amount |

`difference_minor = actual - expected` is a generated column. A match with a non-zero difference beyond tolerance is still an **active** match, so the records are paired and not re-matched, and it carries an exception explaining the gap. In the seed, the user's example (₦10,000 paid, ₦150 fee, expected ₦9,850, bank received ₦9,700) is match `516` with difference `-15000` and exception `601`.

**Dedupe keys.** `source_record.natural_key` is computed by each provider or bank adapter. For bank lines without a stable id, the adapter hashes the line's content plus an occurrence index within the file, so two genuinely identical lines on one day are not merged. `provider_event.dedupe_key` follows ARCHITECTURE.md 3.9.

**Identifiers.** `uuid` primary keys with `gen_random_uuid()` (random v4, built in). Sorted lock order uses the uuid value. A time-ordered id would give better index locality, and is a possible later change. It is not needed at this scale.

**Voiding.** Imported records can be voided (never deleted) with a user and a reason, and only while they have no active match. Voided records disappear from lists through the `voided_at IS NULL` partial indexes.

**Better Auth tables.** They are generated, not hand-written. Two fields are added through Better Auth's config: `role` and `isActive`. DATA_MODEL does not redefine them. It only adds the role CHECK (migration 0003) and grants (0012).


## 4. Schema

The SQL below is exactly what was executed, in this order. Each file is one migration. The only thing replaced in a real project is the Better Auth stub (see section 8).

### 4.1 Migration 0001: Roles and extensions (superuser, once)

```sql
-- 0001: run ONCE by a superuser / infrastructure step, not by the application.
-- Creates group roles (NOLOGIN). Real environments add LOGIN roles that inherit
-- from these, with passwords supplied by infrastructure, never by a migration.

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- required by pg-boss; harmless here

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'recon_owner')    THEN CREATE ROLE recon_owner    NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'recon_api')      THEN CREATE ROLE recon_api      NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'recon_worker')   THEN CREATE ROLE recon_worker   NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'recon_readonly') THEN CREATE ROLE recon_readonly NOLOGIN; END IF;
END $$;

-- recon_owner owns every object and is the only role that runs migrations.
-- None of the runtime roles may own tables, create objects, or bypass RLS.
ALTER ROLE recon_api      NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
ALTER ROLE recon_worker   NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
ALTER ROLE recon_readonly NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
ALTER ROLE recon_owner    NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO recon_owner;
GRANT USAGE ON SCHEMA public TO recon_api, recon_worker, recon_readonly;

-- Objects created by recon_owner are invisible to everyone until explicitly granted.
ALTER DEFAULT PRIVILEGES FOR ROLE recon_owner IN SCHEMA public REVOKE ALL ON TABLES    FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE recon_owner IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE recon_owner IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC;
```

### 4.2 Migration 0002: Enumerated types

```sql
-- 0002: enumerated types. Native enums are mapped by Prisma as enums.
-- Adding a value later is safe (ALTER TYPE ... ADD VALUE); removing one is not.

CREATE TYPE account_kind        AS ENUM ('internal', 'provider', 'bank');
CREATE TYPE record_kind         AS ENUM ('internal_payment', 'internal_refund',
                                         'provider_payment', 'provider_refund', 'provider_settlement',
                                         'bank_credit', 'bank_debit');
CREATE TYPE money_direction     AS ENUM ('inflow', 'outflow');
CREATE TYPE ingestion_origin    AS ENUM ('import', 'webhook', 'api', 'sync', 'simulator');

CREATE TYPE match_leg           AS ENUM ('internal_to_provider', 'payments_to_settlement', 'settlement_to_bank');
CREATE TYPE match_status        AS ENUM ('active', 'reversed');
CREATE TYPE match_method        AS ENUM ('auto', 'suggestion_accepted', 'manual');
CREATE TYPE match_side          AS ENUM ('left', 'right');

CREATE TYPE exception_category  AS ENUM ('amount_mismatch', 'missing_in_provider', 'missing_in_bank',
                                         'missing_internal', 'duplicate', 'unexpected_fee',
                                         'unmatched_refund', 'settlement_overdue', 'other');
CREATE TYPE exception_status    AS ENUM ('open', 'assigned', 'in_progress', 'pending_approval', 'resolved');
CREATE TYPE resolution_type     AS ENUM ('matched_manually', 'adjusted', 'written_off', 'provider_error',
                                         'bank_error', 'duplicate_confirmed', 'false_positive', 'auto_resolved');

CREATE TYPE adjustment_type     AS ENUM ('fee_difference', 'write_off', 'rounding', 'correction');
CREATE TYPE adjustment_status   AS ENUM ('applied', 'pending_approval', 'rejected', 'reversed');

CREATE TYPE import_status       AS ENUM ('queued', 'processing', 'completed', 'completed_with_errors', 'failed', 'voided');
CREATE TYPE import_row_outcome  AS ENUM ('accepted', 'rejected', 'duplicate');

CREATE TYPE event_status        AS ENUM ('received', 'processed', 'awaiting_dependency', 'failed', 'ignored');
CREATE TYPE provider_txn_kind   AS ENUM ('charge', 'refund');
CREATE TYPE txn_status          AS ENUM ('pending', 'processing', 'succeeded', 'failed', 'reversed');

CREATE TYPE run_status          AS ENUM ('queued', 'running', 'completed', 'failed');
CREATE TYPE audit_actor_type    AS ENUM ('user', 'system', 'job', 'simulator');
CREATE TYPE fault_mode          AS ENUM ('fail_next', 'delay');
```

### 4.3 Migration 0003: Constraints on the Better Auth `user` table

```sql
-- 0003: constraints on the Better Auth tables.
-- The tables ("user", session, account, verification) are generated by the Better Auth
-- CLI and created through the Prisma schema. This migration only adds what generation
-- cannot express. It assumes two additional user fields were declared in the Better Auth
-- config: role (text) and "isActive" (boolean). Column names follow the generated schema.

ALTER TABLE "user"
  ADD CONSTRAINT user_role_valid CHECK (role IN ('ADMIN', 'ANALYST', 'VIEWER'));
```

### 4.4 Migration 0004: Accounts, matching rules, matching runs

```sql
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
```

### 4.5 Migration 0005: Imports, webhook events, provider transactions

```sql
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
```

### 4.6 Migration 0006: Source records and import rows

```sql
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
```

### 4.7 Migration 0007: Matches and match items

```sql
-- 0007: matches and their items.
-- Semantics (enforced in the domain layer, protected structurally here):
--   internal_to_provider   : left = internal records, right = provider records;      amounts compared gross
--   payments_to_settlement : left = provider payments (+) and refunds (-), counted at NET,
--                            right = one provider_settlement;                         expected = sum(sign*allocated), actual = settlement net
--   settlement_to_bank     : left = provider_settlement, right = bank_credit;         expected = settlement net, actual = bank amount

CREATE TABLE match (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  leg                   match_leg NOT NULL,
  status                match_status NOT NULL DEFAULT 'active',
  method                match_method NOT NULL,
  confidence            numeric(4,3) CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1),
  ruleset_id            uuid REFERENCES matching_ruleset(id),
  run_id                uuid REFERENCES matching_run(id),
  currency              char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  expected_minor        bigint NOT NULL,
  actual_minor          bigint NOT NULL,
  difference_minor      bigint GENERATED ALWAYS AS (actual_minor - expected_minor) STORED,
  tolerance_minor       bigint NOT NULL DEFAULT 0 CHECK (tolerance_minor >= 0),
  reason                text,
  created_by_user_id    text REFERENCES "user"(id),
  created_by_actor      text NOT NULL DEFAULT 'system',        -- label for non-user actors, e.g. 'worker:matching'
  created_at            timestamptz NOT NULL DEFAULT now(),
  requires_approval     boolean NOT NULL DEFAULT false,        -- reserved for maker-checker
  approved_by_user_id   text REFERENCES "user"(id),
  approved_at           timestamptz,
  reversed_at           timestamptz,
  reversed_by_user_id   text REFERENCES "user"(id),
  reversal_reason       text,
  version               integer NOT NULL DEFAULT 1,
  UNIQUE (id, leg),                                            -- target for match_item's composite FK
  CHECK (method <> 'manual' OR (coalesce(length(btrim(reason)), 0) > 0 AND created_by_user_id IS NOT NULL)),
  CHECK (method = 'manual' OR confidence IS NOT NULL),
  CHECK ((status = 'reversed') = (reversed_at IS NOT NULL)),
  CHECK (status <> 'reversed' OR (reversed_by_user_id IS NOT NULL AND coalesce(length(btrim(reversal_reason)), 0) > 0)),
  CHECK (approved_by_user_id IS NULL OR approved_by_user_id IS DISTINCT FROM created_by_user_id),   -- maker is never the checker
  CHECK (NOT requires_approval OR status <> 'active' OR approved_by_user_id IS NOT NULL)
);

CREATE TABLE match_item (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id         uuid NOT NULL,
  leg              match_leg NOT NULL,                          -- copied from the match; keeps the uniqueness rule declarative
  source_record_id uuid NOT NULL REFERENCES source_record(id),
  side             match_side NOT NULL,
  sign             smallint NOT NULL DEFAULT 1 CHECK (sign IN (1, -1)),   -- -1 for deductions such as refunds in a settlement
  allocated_minor  bigint NOT NULL CHECK (allocated_minor > 0),
  is_active        boolean NOT NULL DEFAULT true,               -- mirrors match.status; maintained by a trigger, not by the app
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (match_id, leg) REFERENCES match (id, leg),
  UNIQUE (match_id, source_record_id)
);

-- THE core integrity rule: within one leg, a record belongs to at most one ACTIVE match.
-- (A provider payment may be active in leg 1 AND leg 2, which is why leg is part of the key.)
CREATE UNIQUE INDEX match_item_one_active_per_leg
  ON match_item (source_record_id, leg) WHERE is_active;
```

### 4.8 Migration 0008: Exceptions, evidence, comments, adjustments

```sql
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
```

### 4.9 Migration 0009: Audit log and operational tables

```sql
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
```

### 4.10 Migration 0010: Triggers and guard functions

```sql
-- 0010: triggers that make the integrity rules independent of application code.

-- ---------- generic helpers ----------
CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: table is append-only', TG_OP, TG_TABLE_NAME
    USING ERRCODE = '23000';   -- integrity_constraint_violation
END $$;

-- Only the columns named in the trigger arguments may change.
-- NOTE: generated columns are computed AFTER BEFORE triggers run, so NEW holds NULL for them; list them as allowed.
CREATE FUNCTION forbid_update_except() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - TG_ARGV) IS DISTINCT FROM (to_jsonb(OLD) - TG_ARGV) THEN
    RAISE EXCEPTION 'immutable columns of % cannot be changed', TG_TABLE_NAME USING ERRCODE = '23000';
  END IF;
  RETURN NEW;
END $$;

-- Optimistic concurrency: every update must bump version by exactly one.
CREATE FUNCTION enforce_version_increment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.version IS DISTINCT FROM OLD.version + 1 THEN
    RAISE EXCEPTION 'VERSION_MISMATCH: % must set version = % (got %)', TG_TABLE_NAME, OLD.version + 1, NEW.version
      USING ERRCODE = '40001';  -- serialization_failure: callers treat it as retryable/conflict
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- ---------- audit: append-only ----------
CREATE TRIGGER audit_log_no_update_delete BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ---------- audit: must be written in the same transaction as the change it describes ----------
CREATE FUNCTION require_audit_in_txn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.audit_log
                  WHERE txid = txid_current() AND entity_type = TG_ARGV[0] AND entity_id = NEW.id::text) THEN
    RAISE EXCEPTION 'AUDIT_REQUIRED: no audit_log row for % % in this transaction', TG_ARGV[0], NEW.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER match_audit_required AFTER INSERT OR UPDATE ON match
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_audit_in_txn('match');
CREATE CONSTRAINT TRIGGER exception_audit_required AFTER INSERT OR UPDATE ON exception
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_audit_in_txn('exception');
CREATE CONSTRAINT TRIGGER adjustment_audit_required AFTER INSERT OR UPDATE ON adjustment
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_audit_in_txn('adjustment');

-- ---------- facts are immutable ----------
CREATE FUNCTION source_record_void_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'source_record % is already voided', OLD.id USING ERRCODE = '23000';
  END IF;
  IF EXISTS (SELECT 1 FROM public.match_item WHERE source_record_id = OLD.id AND is_active) THEN
    RAISE EXCEPTION 'source_record % has an active match; unreconcile it before voiding', OLD.id USING ERRCODE = '23000';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER source_record_immutable BEFORE UPDATE ON source_record
  FOR EACH ROW EXECUTE FUNCTION forbid_update_except('voided_at', 'voided_by_user_id', 'void_reason');
CREATE TRIGGER source_record_void BEFORE UPDATE ON source_record
  FOR EACH ROW EXECUTE FUNCTION source_record_void_guard();
CREATE TRIGGER source_record_no_delete BEFORE DELETE ON source_record
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER matching_ruleset_immutable BEFORE UPDATE ON matching_ruleset
  FOR EACH ROW EXECUTE FUNCTION forbid_update_except('is_active');
CREATE TRIGGER matching_ruleset_no_delete BEFORE DELETE ON matching_ruleset
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER exception_comment_append_only BEFORE UPDATE OR DELETE ON exception_comment
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---------- matches: structure frozen, status is a one-way street ----------
CREATE FUNCTION match_status_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'reversed' AND NEW.status <> 'reversed' THEN
    RAISE EXCEPTION 'a reversed match cannot be reactivated; create a new match' USING ERRCODE = '23000';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER match_immutable BEFORE UPDATE ON match
  FOR EACH ROW EXECUTE FUNCTION forbid_update_except('status', 'reversed_at', 'reversed_by_user_id',
                                                     'reversal_reason', 'approved_by_user_id', 'approved_at', 'version',
                                                     'difference_minor');   -- generated column: NULL inside BEFORE triggers
CREATE TRIGGER match_status_oneway BEFORE UPDATE ON match
  FOR EACH ROW EXECUTE FUNCTION match_status_guard();
CREATE TRIGGER match_version BEFORE UPDATE ON match
  FOR EACH ROW EXECUTE FUNCTION enforce_version_increment();
CREATE TRIGGER match_no_delete BEFORE DELETE ON match
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Items follow their match. SECURITY DEFINER so runtime roles need NO update right on match_item.
CREATE FUNCTION match_propagate_status() RETURNS trigger LANGUAGE plpgsql
  SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    UPDATE public.match_item SET is_active = (NEW.status = 'active') WHERE match_id = NEW.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER match_status_propagate AFTER UPDATE OF status ON match
  FOR EACH ROW EXECUTE FUNCTION match_propagate_status();

CREATE FUNCTION match_item_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_status match_status;
BEGIN
  SELECT status INTO parent_status FROM public.match WHERE id = NEW.match_id;
  IF parent_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'items can only be added to an active match' USING ERRCODE = '23000';
  END IF;
  NEW.is_active := true;
  RETURN NEW;
END $$;
CREATE TRIGGER match_item_insert BEFORE INSERT ON match_item
  FOR EACH ROW EXECUTE FUNCTION match_item_insert_guard();
CREATE TRIGGER match_item_immutable BEFORE UPDATE ON match_item
  FOR EACH ROW EXECUTE FUNCTION forbid_update_except('is_active');
CREATE TRIGGER match_item_no_delete BEFORE DELETE ON match_item
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---------- adjustments never disappear ----------
CREATE TRIGGER adjustment_version BEFORE UPDATE ON adjustment
  FOR EACH ROW EXECUTE FUNCTION enforce_version_increment();
CREATE TRIGGER adjustment_no_delete BEFORE DELETE ON adjustment
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---------- exceptions and projections: versioned, timestamped ----------
CREATE TRIGGER exception_version BEFORE UPDATE ON exception
  FOR EACH ROW EXECUTE FUNCTION enforce_version_increment();
CREATE TRIGGER exception_touch BEFORE UPDATE ON exception
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER exception_no_delete BEFORE DELETE ON exception
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER provider_transaction_version BEFORE UPDATE ON provider_transaction
  FOR EACH ROW EXECUTE FUNCTION enforce_version_increment();
CREATE TRIGGER provider_transaction_touch BEFORE UPDATE ON provider_transaction
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------- events: payload frozen, only processing state moves ----------
CREATE TRIGGER provider_event_immutable BEFORE UPDATE ON provider_event
  FOR EACH ROW EXECUTE FUNCTION forbid_update_except('status', 'attempts', 'processed_at', 'last_error');
CREATE TRIGGER provider_event_no_delete BEFORE DELETE ON provider_event
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
```

### 4.11 Migration 0011: Indexes

```sql
-- 0011: secondary indexes, each tied to a query the application actually runs.

-- source_record: candidate generation for matching
CREATE INDEX source_record_reference     ON source_record (reference) WHERE reference IS NOT NULL;
CREATE INDEX source_record_candidates    ON source_record (kind, amount_minor, occurred_at) WHERE voided_at IS NULL;
CREATE INDEX source_record_bank_window   ON source_record (account_id, kind, value_date) WHERE value_date IS NOT NULL;
-- source_record: keyset-paginated lists (newest first, stable tiebreak on id)
CREATE INDEX source_record_list          ON source_record (kind, occurred_at DESC, id DESC) WHERE voided_at IS NULL;
CREATE INDEX source_record_batch         ON source_record (import_batch_id) WHERE import_batch_id IS NOT NULL;

-- match / match_item: "which records are unmatched" is an anti-join on the partial unique index above
CREATE INDEX match_list                  ON match (leg, status, created_at DESC, id DESC);
CREATE INDEX match_run                   ON match (run_id) WHERE run_id IS NOT NULL;
CREATE INDEX match_item_by_match         ON match_item (match_id);
CREATE INDEX match_item_by_record        ON match_item (source_record_id);

-- exceptions: work queues
CREATE INDEX exception_queue             ON exception (status, category, priority, created_at DESC, id DESC);
CREATE INDEX exception_assignee          ON exception (assigned_to_user_id, status) WHERE assigned_to_user_id IS NOT NULL;
CREATE INDEX exception_by_match          ON exception (match_id) WHERE match_id IS NOT NULL;
CREATE INDEX exception_record_by_record  ON exception_record (source_record_id);
CREATE INDEX exception_comment_thread    ON exception_comment (exception_id, created_at);
CREATE INDEX adjustment_by_exception     ON adjustment (exception_id);

-- audit: per-entity history, per-actor history, time range, request tracing
CREATE INDEX audit_entity                ON audit_log (entity_type, entity_id, id);
CREATE INDEX audit_actor                 ON audit_log (actor_user_id, id) WHERE actor_user_id IS NOT NULL;
CREATE INDEX audit_time                  ON audit_log (occurred_at);
CREATE INDEX audit_correlation           ON audit_log (correlation_id) WHERE correlation_id IS NOT NULL;
CREATE INDEX audit_txid                  ON audit_log (txid);

-- ingestion
CREATE INDEX provider_event_backlog      ON provider_event (status, received_at) WHERE status IN ('received', 'awaiting_dependency', 'failed');
CREATE INDEX provider_event_by_type      ON provider_event (account_id, event_type, received_at DESC);
CREATE INDEX provider_txn_by_reference   ON provider_transaction (account_id, reference) WHERE reference IS NOT NULL;
CREATE INDEX provider_txn_parked_refunds ON provider_transaction (account_id, parent_ref) WHERE parent_id IS NULL AND parent_ref IS NOT NULL;
CREATE INDEX import_batch_recent         ON import_batch (account_id, created_at DESC);
CREATE INDEX import_row_outcome          ON import_row (batch_id, outcome);

-- housekeeping
CREATE INDEX idempotency_key_age         ON idempotency_key (created_at);
CREATE INDEX fault_injection_active      ON fault_injection (job_name) WHERE remaining > 0;
```

> **Note (T0.8, ADR 0008):** `source_record_list` leads with `kind`, so a newest-first list across all kinds cannot use it for ordering. That is fine at 29 rows. T2.3's benchmark at 100k records must measure the unfiltered list query and choose between a partial index on `(occurred_at DESC, id DESC)` and always filtering by `kind`.

### 4.12 Migration 0012: Row level security and grants

```sql
-- 0012: row level security (one narrow use) and least-privilege grants.
-- Run as recon_owner AFTER the Better Auth tables exist.

-- ---------- RLS: the API may only create INTERNAL records ----------
-- Provider and bank facts must come from the worker (webhooks, sync, imports).
-- This stops a compromised or buggy API process from forging provider or bank records.
ALTER TABLE source_record ENABLE ROW LEVEL SECURITY;   -- not FORCE: the owner (migrations, seed) is exempt

CREATE POLICY source_record_read ON source_record FOR SELECT
  TO recon_api, recon_worker, recon_readonly USING (true);
CREATE POLICY source_record_api_insert ON source_record FOR INSERT
  TO recon_api WITH CHECK (kind IN ('internal_payment', 'internal_refund') AND origin = 'api');
CREATE POLICY source_record_worker_insert ON source_record FOR INSERT
  TO recon_worker WITH CHECK (true);
CREATE POLICY source_record_void ON source_record FOR UPDATE
  TO recon_api, recon_worker USING (true) WITH CHECK (true);   -- column grants below limit this to the void columns

-- ---------- Better Auth tables: the API owns sessions and credentials ----------
GRANT SELECT, INSERT, UPDATE         ON "user"                                  TO recon_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON session, account, verification          TO recon_api;
GRANT SELECT (id, name, email, role, "isActive")  ON "user"                     TO recon_worker, recon_readonly;

-- ---------- reference data ----------
GRANT SELECT, INSERT, UPDATE ON source_account                                  TO recon_api;
GRANT SELECT                 ON source_account                                  TO recon_worker, recon_readonly;
GRANT SELECT, INSERT         ON matching_ruleset                                TO recon_api;
GRANT UPDATE (is_active)     ON matching_ruleset                                TO recon_api;
GRANT SELECT                 ON matching_ruleset                                TO recon_worker, recon_readonly;
GRANT SELECT, INSERT         ON matching_run                                    TO recon_api;
GRANT SELECT, INSERT, UPDATE ON matching_run                                    TO recon_worker;
GRANT SELECT                 ON matching_run                                    TO recon_readonly;

-- ---------- ingestion ----------
GRANT SELECT, INSERT         ON import_batch                                    TO recon_api;
GRANT UPDATE (status, voided_at, voided_by_user_id, void_reason) ON import_batch TO recon_api;
GRANT SELECT, UPDATE         ON import_batch                                    TO recon_worker;
GRANT SELECT                 ON import_batch                                    TO recon_readonly;
GRANT INSERT                 ON import_batch_file                               TO recon_api;           -- write-only for the API
GRANT SELECT, DELETE         ON import_batch_file                               TO recon_worker;        -- retention job deletes
GRANT SELECT                 ON import_row                                      TO recon_api, recon_readonly;
GRANT SELECT, INSERT         ON import_row                                      TO recon_worker;

GRANT SELECT, INSERT         ON provider_event                                  TO recon_api;
GRANT SELECT                 ON provider_event                                  TO recon_readonly;
GRANT SELECT                 ON provider_event                                  TO recon_worker;
GRANT UPDATE (status, attempts, processed_at, last_error) ON provider_event     TO recon_worker;
GRANT INSERT                 ON provider_event_raw                              TO recon_api;           -- write-only for the API
GRANT SELECT, DELETE         ON provider_event_raw                              TO recon_worker;
GRANT SELECT                 ON provider_transaction                            TO recon_api, recon_readonly;
GRANT SELECT, INSERT, UPDATE ON provider_transaction                            TO recon_worker;

-- ---------- records (RLS above narrows INSERT for the API) ----------
GRANT SELECT, INSERT         ON source_record                                   TO recon_api, recon_worker;
GRANT UPDATE (voided_at, voided_by_user_id, void_reason) ON source_record       TO recon_api, recon_worker;
GRANT SELECT                 ON source_record                                   TO recon_readonly;

-- ---------- matching and exceptions: both processes run the same use cases ----------
GRANT SELECT, INSERT, UPDATE ON match                                           TO recon_api, recon_worker;
GRANT SELECT, INSERT         ON match_item                                      TO recon_api, recon_worker;   -- no UPDATE: a trigger maintains is_active
GRANT SELECT, INSERT, UPDATE ON exception                                       TO recon_api, recon_worker;
GRANT SELECT, INSERT         ON exception_record, exception_comment             TO recon_api, recon_worker;
GRANT SELECT, INSERT, UPDATE ON adjustment                                      TO recon_api, recon_worker;
GRANT SELECT                 ON match, match_item, exception, exception_record,
                                exception_comment, adjustment                   TO recon_readonly;

-- ---------- audit and operations ----------
GRANT SELECT, INSERT         ON audit_log                                       TO recon_api, recon_worker;   -- never UPDATE, DELETE, TRUNCATE
GRANT SELECT                 ON audit_log                                       TO recon_readonly;
GRANT SELECT, INSERT         ON idempotency_key                                 TO recon_api, recon_worker;
GRANT DELETE                 ON idempotency_key                                 TO recon_worker;              -- retention
GRANT SELECT, INSERT, UPDATE ON fault_injection                                 TO recon_api;
GRANT SELECT                 ON fault_injection                                 TO recon_worker;
GRANT UPDATE (remaining)     ON fault_injection                                 TO recon_worker;
GRANT SELECT, INSERT, UPDATE ON simulator_run                                   TO recon_api;
GRANT SELECT, UPDATE         ON simulator_run                                   TO recon_worker;

-- Trigger functions need no EXECUTE grant for the roles that fire them: the privilege is checked when the
-- trigger is created (by recon_owner), not when it fires. The one SECURITY DEFINER function runs as recon_owner.
REVOKE EXECUTE ON FUNCTION match_propagate_status() FROM PUBLIC;
```

### 4.13 Migration 0013: Additions the UI contract needs

Added after Prompt 4. Designing the screens exposed three gaps in the model: people need readable reference numbers, the dashboard needs sync health, and the "worker down" banner needs a heartbeat. See BACKEND_CONTRACT.md.

```sql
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
```

## 5. Access rules

### 5.1 Who can do what (application level, enforced in `application` and the API)

| Action | Viewer | Analyst | Admin |
| --- | --- | --- | --- |
| Read records, matches, exceptions, audit log | Yes | Yes | Yes |
| Upload files, create internal payments through the API | No | Yes | Yes |
| Create, assign, comment on, resolve exceptions | No | Yes | Yes |
| Manual match, unreconcile, void an import | No | Yes | Yes |
| Approve a high-value adjustment or unreconcile (maker-checker, post-MVP) | No | Yes, never their own | Yes, never their own |
| Manage users and roles, matching rules, accounts | No | No | Yes |
| Use the simulator, inject faults, retry dead jobs | No | No | Yes |

### 5.2 Who can touch each table (database level)

The three runtime roles are NOLOGIN group roles. Real login roles inherit from them. In the Compose dev stack, `infra/postgres/init/02-dev-login-roles.sh` creates `recon_api_login`, `recon_worker_login`, `recon_readonly_login` and `recon_owner_login`; the migration login runs `SET ROLE recon_owner` first so new objects belong to `recon_owner` (checked by `pnpm db:verify`). `recon_owner` owns every object, runs migrations, and is never used by a running process.

| Table | `recon_api` | `recon_worker` | `recon_readonly` |
| --- | --- | --- | --- |
| `user`, `session`, `account`, `verification` | read, insert, update (sessions and verification also delete) | read allowed `user` columns only | read allowed `user` columns only (no credentials tables) |
| `source_account` | read, insert, update | read | read |
| `matching_ruleset` | read, insert, activate (`is_active` only) | read | read |
| `matching_run` | read, insert | read, insert, update | read |
| `import_batch` | read, insert, update status and void columns | read, update | read |
| `import_batch_file` | **insert only** (cannot read back) | read, delete (retention) | none |
| `import_row` | read | read, insert | read |
| `provider_event` | read, insert | read, update processing state only | read |
| `provider_event_raw` | **insert only** | read, delete (retention) | none |
| `provider_transaction` | read | read, insert, update | read |
| `source_record` | read, insert **internal kinds with origin `api` only** (RLS), update void columns | read, insert any kind, update void columns | read |
| `match` | read, insert, update status columns only (trigger) | same | read |
| `match_item` | read, insert (no update, a trigger owns `is_active`) | same | read |
| `exception`, `adjustment` | read, insert, update | same | read |
| `exception_record`, `exception_comment` | read, insert (comments are append-only) | same | read |
| `audit_log` | **read, insert only** | **read, insert only** | read |
| `idempotency_key` | read, insert | read, insert, delete (retention) | none |
| `fault_injection`, `simulator_run` | read, insert, update | read, update `remaining` / state | none |
| `provider_sync_state`, `worker_heartbeat` | read | read, insert, update (heartbeat rows also delete) | read |

No runtime role can `DELETE` or `TRUNCATE` a financial table, create objects, disable triggers, or become the owner.

### 5.3 Row level security: what it does here, and what it does not

**What RLS does here.** `source_record` has RLS enabled with four policies:

- Everyone with access can read (`USING (true)`).
- `recon_api` can insert only where `kind IN ('internal_payment','internal_refund') AND origin = 'api'`.
- `recon_worker` can insert any kind.
- `recon_api` and `recon_worker` can update, but column grants restrict that to the three void columns.

This blocks a compromised or buggy API process from fabricating provider or bank facts. Those must arrive through webhooks, sync or imports handled by the worker.

**What RLS deliberately does not do.** There is no per-user or per-role row filtering. Reasons:

1. There is one business and one client of the database (the API). Role rules are clearer and testable in the `application` layer, where they can produce proper error codes.
2. Database-enforced per-user filtering would need the API to set a session variable per request (`SET LOCAL app.user_id`) through Prisma and a pooled connection. That is a real source of bugs and of "works until the pool reuses a connection" leaks.
3. Nothing in the domain has owner-scoped rows. Every analyst legitimately sees every exception.

**When this changes.** If the platform becomes multi-tenant, add `tenant_id` to every table and enable RLS with `USING (tenant_id = current_setting('app.tenant_id')::uuid)`, set with `SET LOCAL` inside every transaction. That is a larger change than it looks and should be designed, not retrofitted.

### 5.4 How each protection could be bypassed if written wrongly, and what prevents it

| Protection | How it could be defeated | Prevention in this design |
| --- | --- | --- |
| RLS on `source_record` | A second permissive policy such as `FOR ALL USING (true)` silently ORs with the narrow one. A policy without a `TO` clause applies to PUBLIC. A role with `BYPASSRLS`, or the table owner without `FORCE`, ignores RLS. A view owned by the owner skips RLS unless it is `security_invoker`. | Every policy names its roles. Runtime roles are `NOBYPASSRLS`. Only the migration owner is exempt, and it never runs at runtime. Tests assert that the API cannot insert provider, bank or mis-labelled internal rows. No views are used. |
| Column grants | `GRANT UPDATE ON table` (whole table) added later overrides the narrow column grant. | Grants live in one migration (0012). Tests assert the API cannot update `source_record.amount_minor` or any `match_item` column. |
| Append-only `audit_log` | `TRUNCATE` skips row triggers. The owner can `DISABLE TRIGGER` or `DROP TRIGGER`. A superuser can set `session_replication_role = replica`. | `TRUNCATE` is revoked and also blocked by a statement trigger. Runtime roles are not the owner and cannot disable triggers or set replication role (tests cover all three). **Limit:** the owner and superusers can still tamper. The honest remedies are an external log shipper and, later, hash chaining (not included). |
| Audit-in-same-transaction guard | The check only proves that *an* audit row exists for that entity in the transaction, not that it is accurate. | Use-case tests must assert the audit row's `before`, `after`, actor and reason. The guard prevents forgetting, not lying. |
| `match_item` uniqueness | The index depends on `is_active`. If the trigger that maintains it is dropped, reversed matches would keep blocking records, or active ones could escape. | Tests cover reversal freeing records and double-match rejection. Triggers are in a migration only the owner can change. |
| SECURITY DEFINER trigger | A malicious `search_path` or unqualified name lets a caller substitute their own table. | The function pins `search_path = pg_catalog, public`, uses schema-qualified names, and has `EXECUTE` revoked from PUBLIC. |
| `CHECK` constraints | A CHECK that evaluates to NULL **passes**. | All text-presence checks use `coalesce(length(btrim(...)), 0) > 0`. Tests include NULL cases. (This was a real bug in my first draft, section 12.) |
| Immutability triggers | Generated columns are NULL inside BEFORE triggers, so a naive row comparison either blocks valid updates or hides real ones. | Generated columns are explicitly exempted. Tests cover both a valid reversal and a blocked edit. |

## 6. Indexes and performance

Measured on PostgreSQL 16.15 in a sandbox with 120,029 `source_record` rows and about 108,000 active `match_item` rows, after `ANALYZE`. Indicative only.

| Query the app runs | Index it uses | Measured |
| --- | --- | --- |
| First page (50) of unmatched internal payments in leg 1, newest first | anti-join on `match_item_one_active_per_leg`, keyset order on `occurred_at, id` | about 33 ms (parallel scan plus sort; acceptable at this size) |
| Candidates for one record by merchant reference | `source_record_reference` | 0.03 ms |
| Candidates by kind, amount and time window | `source_record_candidates` | 0.09 ms |
| History of one entity | `audit_entity (entity_type, entity_id, id)` | 0.02 ms |
| "Is this record already actively matched in this leg" (re-check under lock) | the unique partial index, index-only scan | under 0.1 ms |
| Open exceptions work queue | `exception_queue` (planner used a sequential scan on a handful of rows, as it should) | 0.04 ms |

Other indexes exist for assignee queues, per-run matches, parked refunds (`provider_txn_parked_refunds`), the webhook backlog, per-batch rows and audit by actor, time, correlation id and transaction id. See migration 0011. Each one is tied to a stated query.

**What will get slow as data grows.**

- `audit_log` and `import_row` grow fastest. Partition `audit_log` by month and add a retention rule for `import_row` before either exceeds roughly 10 million rows. Not needed for the 50,000-row target.
- The unmatched-records anti-join is fast with the partial index but degrades if most records are unmatched. A per-leg "work queue" table would fix that, only if measurements show it.
- The audit-in-transaction guard adds one indexed lookup per changed match, exception or adjustment. Measure it in the matching-throughput test before declaring it free.
- Row locking on immutable `source_record` rows rewrites tuple headers. If Spike 1 shows churn, use `pg_advisory_xact_lock` keyed by record id instead.

## 7. Data lifecycle

| Event | What happens |
| --- | --- |
| Delete a record, match, match item, exception, adjustment, audit row, event | **Not possible** at runtime, and blocked by trigger even for the owner. Corrections are new rows. |
| Wrong match | Unreconcile: match goes `reversed` with user and reason, items are deactivated by trigger, records become matchable again, exceptions are reopened or raised again (a new exception is allowed once the old one is resolved). |
| Bad import file | Void the batch (user, reason). Its unmatched records are voided. If any have active matches, unreconcile first. The same file may then be re-imported because the duplicate-file index ignores voided batches. |
| Same file uploaded twice | Rejected by `UNIQUE (account_id, content_sha256) WHERE status <> 'voided'`. |
| Duplicate webhook | Absorbed by `UNIQUE (account_id, dedupe_key)` and `ON CONFLICT DO NOTHING`. |
| Uploaded file bytes, raw webhook bodies | Kept in restricted tables. The worker's retention job may delete them after a chosen period (for example 90 days), because facts and audit remain. |
| Job idempotency keys | Pruned by the worker after a retention period (for example 7 days, longer than the maximum job retry window). |
| User leaves | Set `isActive = false` and revoke sessions. **Do not delete the user**: foreign keys from matches, exceptions and imports are `RESTRICT`, and audit rows keep the user id and a label snapshot. |
| User account erasure | Not supported. The project uses synthetic data only. A real system would need a documented anonymization approach. |
| Cascades | Only `import_row` and `import_batch_file` cascade from a batch, and `provider_event_raw` from its event. Batches and events are never deleted at runtime, so cascades only matter for test cleanup and retention. |
| Orphans | Prevented by foreign keys with no `CASCADE` on financial tables. The race test asserts no orphan matches after concurrent failures. |

## 8. Migrations and seed data

### 8.1 Ordered migration files

| File | Run by | Contents |
| --- | --- | --- |
| 0001_roles_and_extensions | superuser or infrastructure, once | roles, `pgcrypto`, schema privileges. Its SQL comment says pg-boss requires `pgcrypto`; that is wrong (T0b.11). The comment stays because this block, `db-kit` 0001 and the Compose init script must be identical |
| 0002_enums | owner | enumerated types |
| (Prisma/Better Auth) | owner | `user`, `session`, `account`, `verification` plus `role`, `isActive`. The Prisma migrations hold the kit's test stub as `20261204000025_auth_placeholder` (ADR 0004), and Spike 3C's follow-up `20261204000140_auth_real_tables` (project-authored, applied after 0013) alters it into Better Auth's generated shape: the missing `session`, `account` and `verification` columns and three indexes, in `timestamptz`, with `DEFAULT now()` on `createdAt` and `updatedAt` and no `ON DELETE CASCADE` (ADR 0016, part 3C). The kit's own files are unchanged |
| 0003_auth_constraints | owner | role CHECK on `user` |
| 0004_reference_tables | owner | accounts, rulesets, runs |
| 0005_ingestion_tables | owner | imports, events, provider transactions |
| 0006_records | owner | `source_record`, `import_row` |
| 0007_matching | owner | `match`, `match_item`, the core unique index |
| 0008_exceptions | owner | exceptions, evidence, comments, adjustments |
| 0009_audit_and_ops | owner | `audit_log`, idempotency, faults, simulator runs |
| 0010_guards | owner | all triggers and guard functions |
| 0011_indexes | owner | secondary indexes |
| 0012_rls_and_grants | owner | RLS policies and all grants |
| 0013_ui_contract | owner | reference numbers, sync state, worker heartbeat |
| seed_dev | owner, development only | the dataset in 8.3 |

In the repository each file above is a Prisma migration folder under `packages/db/prisma/migrations`, holding the SQL unchanged inside a `SET ROLE recon_owner` wrapper (ADR 0004). `seed_dev` is not a migration: `pnpm db:suite` loads it.

### 8.2 How this fits Prisma (decision, with verification in progress)

Prisma's schema file describes tables, columns, enums, relations and ordinary indexes. A lot of what makes this design safe is outside that vocabulary: partial unique indexes, CHECK constraints, triggers, functions, RLS, grants and roles. The plan, settled in task T0.4 (ADR 0004) and replacing the earlier model-first plan:

1. The SQL files in this document, and the same files in `db-kit/`, are the authoritative DDL. Each becomes a Prisma migration folder (`packages/db/prisma/migrations`) holding the SQL unchanged, wrapped in `SET ROLE recon_owner;` and `RESET ROLE;`. The folders are made by hand: `prisma migrate dev` needs a shadow database and the owner login cannot create databases.
2. Prisma applies them with `prisma migrate deploy` as the owner login. `prisma db pull` then produces the models in `schema.prisma`: the models are derived from the database, not the other way round.
3. Never let `prisma migrate dev` or `prisma db push` generate DDL for this database. How drift is detected, and what Prisma ignores, is recorded in `docs/prisma-drift.md`.
4. Three copies of the SQL exist (this document, `db-kit/`, the Prisma migrations). Tests keep them identical, and the 84 checks run on a database built by Prisma (`pnpm db:suite`).

**Verified (T0.4 phase 1, PostgreSQL 16):** the 13 migration files, applied as the owner login one session per file, pass all 84 checks and produce a schema identical to the kit's own build.

**Verified (T0.4, Prisma 7.10.1, PostgreSQL 17):** `prisma migrate deploy` applies the migrations as written, and the 84 checks pass on the result. `db pull` models partial and partial unique indexes natively through the `partialIndexes` preview feature (`where: raw(...)`), `txid_current()` as a `dbgenerated` default, identity columns as `autoincrement()`, composite foreign keys as relations, and a stored generated column as a plain column with a `dbgenerated` default. It only comments on CHECK constraints and row level security, and says nothing about triggers, policies or grants. The pulled schema needs one hand edit (`provider_sync_state`). `prisma migrate diff` sees columns, indexes, partial indexes and generated expressions but not CHECKs, triggers, policies or RLS; the 84 checks see most of those, so CI runs both. Prisma also sees no grants and does not notice an edited, already-applied migration, and a revoked grant is noticed by neither tool. The measured table is in `docs/prisma-drift.md`.

### 8.3 Seed data

`seed_dev.sql` creates three accounts and 29 source records that exercise the whole model. Amounts are in kobo, fees are a flat 1.5 percent for illustration only (**not** a real provider fee schedule), and users are created through Better Auth, not SQL.

| Scenario | Orders | What the data shows | Result in the seed |
| --- | --- | --- | --- |
| Clean path | ORD-1001 | internal, provider, settlement `stl_001`, bank all agree (₦5,000 less ₦75 fee = ₦4,925) | three active matches, no exception |
| The ₦150 shortfall | ORD-1002 | ₦10,000 charged, ₦150 fee, expected ₦9,850, bank shows ₦9,700 | leg 3 match with difference -15,000 and exception `amount_mismatch` |
| Batched settlement | ORD-1003, 1004, 1005 | three payments in one settlement, one bank credit | many-to-one match of 3 payments against `stl_003` |
| Partial refund | ORD-1006 | ₦8,000 charge, ₦3,000 refund deducted in the settlement | leg 2 match with a negative-sign item (788,000 - 300,000 = 488,000) |
| Duplicate charge | ORD-1007 | two provider charges for one order | one matched, the other unmatched with a `duplicate` exception |
| Missing at provider | ORD-1009 | internal order, no provider payment | `missing_in_provider` exception |
| Settlement not yet in bank | ORD-1008 | settlement `stl_005` due 6 Nov, no bank credit | `missing_in_bank` exception |

The seed writes its own audit rows in the same transaction, which is what the audit guard demands. Bulk datasets (tens of thousands of rows, delayed settlements, out-of-order events) come from the simulator, not from this file.


### 8.4 The seed script

```sql
-- seed_dev.sql: small, hand-checkable dataset. Run as recon_owner (RLS and grants do not apply to the owner).
-- All amounts are integer kobo. Fees are 1.5% for illustration only; real provider fee schedules are
-- NOT modeled here (see ARCHITECTURE.md section 10). Users are created through Better Auth, not SQL.
-- A bulk dataset (tens of thousands of rows) comes from the simulator CLI, not from this file.

BEGIN;

CREATE FUNCTION pg_temp.u(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS
$$ SELECT ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;

-- accounts ---------------------------------------------------------------------------------------
INSERT INTO source_account (id, kind, name, provider_code, bank_name, account_mask, currency) VALUES
  (pg_temp.u(1), 'internal', 'Shop backend',          NULL,       NULL,           NULL,   'NGN'),
  (pg_temp.u(2), 'provider', 'Paystack (test mode)',  'paystack', NULL,           NULL,   'NGN'),
  (pg_temp.u(3), 'bank',     'Operations account',    NULL,       'Example Bank', '0123', 'NGN');

INSERT INTO matching_ruleset (id, version, rules, note, is_active) VALUES
  (pg_temp.u(900), 1,
   '{"reference":{"exact":true},"amount_tolerance_minor":0,"date_window_days":{"internal_to_provider":1,"settlement_to_bank":3},"auto_apply_min_confidence":0.9}',
   'seed ruleset', true);

-- records ----------------------------------------------------------------------------------------
-- (id, account, kind, external_id, reference, amount, fee, deduction, net, occurred_at, value_date, due_date)
INSERT INTO source_record
  (id, account_id, account_kind, kind, direction, external_id, reference,
   amount_minor, fee_minor, deduction_minor, net_minor, currency, occurred_at, value_date, due_date, natural_key, origin)
SELECT pg_temp.u(v.id), pg_temp.u(v.acct), a.kind, v.kind::record_kind,
       CASE WHEN v.kind IN ('internal_refund','provider_refund','bank_debit') THEN 'outflow' ELSE 'inflow' END::money_direction,
       v.ext, v.ref, v.amt, v.fee, v.ded, v.net, 'NGN', v.occ::timestamptz, v.vd::date, v.due::date,
       v.kind || ':' || v.ext, 'simulator'
FROM (VALUES
  -- internal orders (what the business believes happened)
  (101,1,'internal_payment','ORD-1001','ORD-1001', 500000,     0,     0,  500000,'2026-11-02 10:15+01',NULL,NULL),
  (102,1,'internal_payment','ORD-1002','ORD-1002',1000000,     0,     0, 1000000,'2026-11-02 11:40+01',NULL,NULL),
  (103,1,'internal_payment','ORD-1003','ORD-1003', 200000,     0,     0,  200000,'2026-11-03 09:05+01',NULL,NULL),
  (104,1,'internal_payment','ORD-1004','ORD-1004', 300000,     0,     0,  300000,'2026-11-03 09:30+01',NULL,NULL),
  (105,1,'internal_payment','ORD-1005','ORD-1005', 450000,     0,     0,  450000,'2026-11-03 14:10+01',NULL,NULL),
  (106,1,'internal_payment','ORD-1006','ORD-1006', 800000,     0,     0,  800000,'2026-11-03 16:45+01',NULL,NULL),
  (107,1,'internal_payment','ORD-1007','ORD-1007', 150000,     0,     0,  150000,'2026-11-04 08:20+01',NULL,NULL),
  (108,1,'internal_payment','ORD-1008','ORD-1008', 600000,     0,     0,  600000,'2026-11-04 12:00+01',NULL,NULL),
  (109,1,'internal_payment','ORD-1009','ORD-1009', 250000,     0,     0,  250000,'2026-11-04 15:30+01',NULL,NULL),  -- never reaches the provider
  (110,1,'internal_refund', 'RFD-1006','ORD-1006', 300000,     0,     0,  300000,'2026-11-04 10:00+01',NULL,NULL),
  -- provider charges and refund (what the gateway reports)
  (201,2,'provider_payment','ch_1001','ORD-1001',  500000,  7500,     0,  492500,'2026-11-02 10:16+01',NULL,NULL),
  (202,2,'provider_payment','ch_1002','ORD-1002', 1000000, 15000,     0,  985000,'2026-11-02 11:41+01',NULL,NULL),
  (203,2,'provider_payment','ch_1003','ORD-1003',  200000,  3000,     0,  197000,'2026-11-03 09:06+01',NULL,NULL),
  (204,2,'provider_payment','ch_1004','ORD-1004',  300000,  4500,     0,  295500,'2026-11-03 09:31+01',NULL,NULL),
  (205,2,'provider_payment','ch_1005','ORD-1005',  450000,  6750,     0,  443250,'2026-11-03 14:11+01',NULL,NULL),
  (206,2,'provider_payment','ch_1006','ORD-1006',  800000, 12000,     0,  788000,'2026-11-03 16:46+01',NULL,NULL),
  (207,2,'provider_payment','ch_1007a','ORD-1007', 150000,  2250,     0,  147750,'2026-11-04 08:21+01',NULL,NULL),
  (208,2,'provider_payment','ch_1007b','ORD-1007', 150000,  2250,     0,  147750,'2026-11-04 08:21+01',NULL,NULL),  -- duplicate charge
  (209,2,'provider_payment','ch_1008','ORD-1008',  600000,  9000,     0,  591000,'2026-11-04 12:01+01',NULL,NULL),
  (210,2,'provider_refund', 'rf_1006','ORD-1006',  300000,     0,     0,  300000,'2026-11-04 10:02+01',NULL,NULL),
  -- provider settlements (gross, fees, deductions, net as reported)
  (301,2,'provider_settlement','stl_001','stl_001',  500000,  7500,      0,  492500,'2026-11-03 06:00+01','2026-11-03','2026-11-03'),
  (302,2,'provider_settlement','stl_002','stl_002', 1000000, 15000,      0,  985000,'2026-11-03 06:00+01','2026-11-03','2026-11-03'),
  (303,2,'provider_settlement','stl_003','stl_003',  950000, 14250,      0,  935750,'2026-11-04 06:00+01','2026-11-04','2026-11-04'),
  (304,2,'provider_settlement','stl_004','stl_004',  800000, 12000, 300000,  488000,'2026-11-05 06:00+01','2026-11-05','2026-11-05'),
  (305,2,'provider_settlement','stl_005','stl_005',  600000,  9000,      0,  591000,'2026-11-05 06:00+01','2026-11-05','2026-11-06'),  -- no bank credit yet
  -- bank credits (what actually arrived)
  (401,3,'bank_credit','bnk-0001','stl_001',  492500,0,0,  492500,'2026-11-03 14:20+01','2026-11-03',NULL),
  (402,3,'bank_credit','bnk-0002','stl_002',  970000,0,0,  970000,'2026-11-03 14:20+01','2026-11-03',NULL),            -- 150.00 naira short
  (403,3,'bank_credit','bnk-0003','stl_003',  935750,0,0,  935750,'2026-11-04 14:05+01','2026-11-04',NULL),
  (404,3,'bank_credit','bnk-0004','stl_004',  488000,0,0,  488000,'2026-11-05 13:50+01','2026-11-05',NULL)
) AS v(id, acct, kind, ext, ref, amt, fee, ded, net, occ, vd, due)
JOIN source_account a ON a.id = pg_temp.u(v.acct);

-- matches ------------------------------------------------------------------------------------------
INSERT INTO match (id, leg, method, confidence, ruleset_id, currency, expected_minor, actual_minor, created_by_actor) VALUES
  -- leg 1: internal <-> provider (gross)
  (pg_temp.u(501),'internal_to_provider','auto',1.000,pg_temp.u(900),'NGN', 500000, 500000,'seed'),
  (pg_temp.u(502),'internal_to_provider','auto',1.000,pg_temp.u(900),'NGN',1000000,1000000,'seed'),
  (pg_temp.u(503),'internal_to_provider','auto',1.000,pg_temp.u(900),'NGN', 200000, 200000,'seed'),
  (pg_temp.u(504),'internal_to_provider','auto',1.000,pg_temp.u(900),'NGN', 300000, 300000,'seed'),
  (pg_temp.u(505),'internal_to_provider','auto',1.000,pg_temp.u(900),'NGN', 450000, 450000,'seed'),
  (pg_temp.u(506),'internal_to_provider','auto',1.000,pg_temp.u(900),'NGN', 800000, 800000,'seed'),
  (pg_temp.u(507),'internal_to_provider','auto',0.950,pg_temp.u(900),'NGN', 150000, 150000,'seed'),   -- first of the two duplicate charges
  (pg_temp.u(508),'internal_to_provider','auto',1.000,pg_temp.u(900),'NGN', 600000, 600000,'seed'),
  (pg_temp.u(509),'internal_to_provider','auto',1.000,pg_temp.u(900),'NGN', 300000, 300000,'seed'),   -- refund
  -- leg 2: provider payments (net) minus refunds -> settlement net
  (pg_temp.u(510),'payments_to_settlement','auto',1.000,pg_temp.u(900),'NGN', 492500, 492500,'seed'),
  (pg_temp.u(511),'payments_to_settlement','auto',1.000,pg_temp.u(900),'NGN', 985000, 985000,'seed'),
  (pg_temp.u(512),'payments_to_settlement','auto',1.000,pg_temp.u(900),'NGN', 935750, 935750,'seed'),  -- many-to-one batch
  (pg_temp.u(513),'payments_to_settlement','auto',1.000,pg_temp.u(900),'NGN', 488000, 488000,'seed'),  -- 788000 - 300000 refund
  (pg_temp.u(514),'payments_to_settlement','auto',1.000,pg_temp.u(900),'NGN', 591000, 591000,'seed'),
  -- leg 3: settlement net <-> bank
  (pg_temp.u(515),'settlement_to_bank','auto',1.000,pg_temp.u(900),'NGN', 492500, 492500,'seed'),
  (pg_temp.u(516),'settlement_to_bank','auto',0.900,pg_temp.u(900),'NGN', 985000, 970000,'seed'),     -- the 150.00 naira discrepancy
  (pg_temp.u(517),'settlement_to_bank','auto',1.000,pg_temp.u(900),'NGN', 935750, 935750,'seed'),
  (pg_temp.u(518),'settlement_to_bank','auto',1.000,pg_temp.u(900),'NGN', 488000, 488000,'seed');

-- (match, leg, record, side, sign, allocated)
INSERT INTO match_item (match_id, leg, source_record_id, side, sign, allocated_minor)
SELECT pg_temp.u(m), l::match_leg, pg_temp.u(r), s::match_side, sg, amt FROM (VALUES
  (501,'internal_to_provider',101,'left',1, 500000),(501,'internal_to_provider',201,'right',1, 500000),
  (502,'internal_to_provider',102,'left',1,1000000),(502,'internal_to_provider',202,'right',1,1000000),
  (503,'internal_to_provider',103,'left',1, 200000),(503,'internal_to_provider',203,'right',1, 200000),
  (504,'internal_to_provider',104,'left',1, 300000),(504,'internal_to_provider',204,'right',1, 300000),
  (505,'internal_to_provider',105,'left',1, 450000),(505,'internal_to_provider',205,'right',1, 450000),
  (506,'internal_to_provider',106,'left',1, 800000),(506,'internal_to_provider',206,'right',1, 800000),
  (507,'internal_to_provider',107,'left',1, 150000),(507,'internal_to_provider',207,'right',1, 150000),
  (508,'internal_to_provider',108,'left',1, 600000),(508,'internal_to_provider',209,'right',1, 600000),
  (509,'internal_to_provider',110,'left',1, 300000),(509,'internal_to_provider',210,'right',1, 300000),
  (510,'payments_to_settlement',201,'left',1, 492500),(510,'payments_to_settlement',301,'right',1, 492500),
  (511,'payments_to_settlement',202,'left',1, 985000),(511,'payments_to_settlement',302,'right',1, 985000),
  (512,'payments_to_settlement',203,'left',1, 197000),(512,'payments_to_settlement',204,'left',1, 295500),
  (512,'payments_to_settlement',205,'left',1, 443250),(512,'payments_to_settlement',303,'right',1, 935750),
  (513,'payments_to_settlement',206,'left',1, 788000),(513,'payments_to_settlement',210,'left',-1, 300000),
  (513,'payments_to_settlement',304,'right',1, 488000),
  (514,'payments_to_settlement',209,'left',1, 591000),(514,'payments_to_settlement',305,'right',1, 591000),
  (515,'settlement_to_bank',301,'left',1, 492500),(515,'settlement_to_bank',401,'right',1, 492500),
  (516,'settlement_to_bank',302,'left',1, 985000),(516,'settlement_to_bank',402,'right',1, 970000),
  (517,'settlement_to_bank',303,'left',1, 935750),(517,'settlement_to_bank',403,'right',1, 935750),
  (518,'settlement_to_bank',304,'left',1, 488000),(518,'settlement_to_bank',404,'right',1, 488000)
) AS t(m, l, r, s, sg, amt);

-- exceptions ---------------------------------------------------------------------------------------
INSERT INTO exception (id, dedupe_key, category, leg, currency, difference_minor, summary, priority, match_id, detected_by) VALUES
  (pg_temp.u(601),'amount_mismatch:settlement_to_bank:'||pg_temp.u(516),'amount_mismatch','settlement_to_bank','NGN',-15000,
   'Bank received ₦9,700.00 for settlement stl_002; expected ₦9,850.00 (₦150.00 short)',1,pg_temp.u(516),'seed'),
  (pg_temp.u(602),'duplicate:internal_to_provider:ORD-1007','duplicate','internal_to_provider','NGN',150000,
   'Two provider charges (ch_1007a, ch_1007b) for reference ORD-1007; one order',2,NULL,'seed'),
  (pg_temp.u(603),'missing_in_provider:internal_to_provider:'||pg_temp.u(109),'missing_in_provider','internal_to_provider','NGN',-250000,
   'No provider payment found for ORD-1009 (₦2,500.00)',3,NULL,'seed'),
  (pg_temp.u(604),'missing_in_bank:settlement_to_bank:'||pg_temp.u(305),'missing_in_bank','settlement_to_bank','NGN',-591000,
   'Settlement stl_005 (₦5,910.00) was due 2026-11-06; no matching bank credit',2,NULL,'seed');

INSERT INTO exception_record (exception_id, source_record_id, role) VALUES
  (pg_temp.u(601),pg_temp.u(302),'evidence'),(pg_temp.u(601),pg_temp.u(402),'evidence'),(pg_temp.u(601),pg_temp.u(202),'evidence'),
  (pg_temp.u(602),pg_temp.u(207),'evidence'),(pg_temp.u(602),pg_temp.u(208),'evidence'),
  (pg_temp.u(603),pg_temp.u(109),'evidence'),
  (pg_temp.u(604),pg_temp.u(305),'evidence');

INSERT INTO provider_sync_state (account_id, last_attempt_at, last_success_at)
VALUES (pg_temp.u(2), '2026-11-05 09:12+01', '2026-11-05 09:12+01');

-- audit: same transaction as the rows above (the deferred guard checks this at COMMIT) ------------------
INSERT INTO audit_log (actor_type, actor_label, action, entity_type, entity_id, after, reason)
SELECT 'system', 'seed', 'match.applied', 'match', id::text, to_jsonb(m) - 'difference_minor', 'seed data' FROM match m;
INSERT INTO audit_log (actor_type, actor_label, action, entity_type, entity_id, after, reason)
SELECT 'system', 'seed', 'exception.opened', 'exception', id::text, to_jsonb(e), 'seed data' FROM exception e;

COMMIT;
```

## 9. Security and integrity test cases

### 9.1 Database-level checks (executed, all passing)

Run them with `db-kit/test/run_all.sh`. Each one runs as the real role (`SET ROLE`), so privileges and RLS are genuinely exercised. A test that expects an error passes only if the error text matches.

**Fixtures** (2)

- fixture: users
- user role must be ADMIN/ANALYST/VIEWER

**A. Data invariants on the seed** (6)

- every active match: left/right item sums equal expected/actual
- seed: exactly one match is out of balance (the 150.00 naira one)
- unmatched provider payments in leg 1 = the duplicate charge only
- unmatched settlements in leg 3 = stl_005 only
- dashboard rulers: the per-leg query returns the hand-computed totals for the seed
- reference numbers: exceptions and matches are numbered 1..n without gaps or duplicates

**B. Integrity rules (as the API role)** (31)

- double match: same record, same leg, second ACTIVE match is rejected
- same record in a DIFFERENT leg is allowed (provider payment 201 is in legs 1 and 2)
- manual match without a reason is rejected
- manual match with a NULL reason is rejected (CHECK must coalesce)
- maker-checker: approver cannot be the creator
- audit guard: changing a match without an audit row in the same transaction fails at COMMIT
- audit guard: the same change WITH an audit row succeeds (reverse match 501)
- reversing a match deactivates ALL its items (trigger), freeing the records
- after unreconcile the same records can be matched again (manual match, with reason)
- a reversed match cannot be reactivated
- items cannot be added to a reversed match
- match structure is frozen (cannot change expected_minor)
- version rule: update without version+1 is rejected
- source_record facts are immutable (owner cannot change amount)
- source_record cannot be deleted (even by owner)
- cannot void a record that has an active match
- can void an unmatched record (with user and reason)
- cannot void twice
- a void needs a non-blank reason
- a void with a NULL reason is rejected too (CHECKs pass on NULL unless coalesced)
- resolving an exception manually needs a note
- resolving with a NULL note is rejected too
- assigned status needs an assignee
- assign then resolve an exception with note (full lifecycle)
- one OPEN exception per dedupe key
- after resolution the same dedupe key can be raised again
- provider payment cannot live in an internal account (composite FK)
- record kind must match account kind
- lower-case currency rejected
- zero amount rejected
- same external id cannot be ingested twice for an account

**C. Privileges, append-only audit, row level security, health tables** (43)

- API cannot UPDATE audit_log
- API cannot DELETE audit_log
- API cannot TRUNCATE audit_log
- worker cannot UPDATE audit_log
- even the OWNER cannot UPDATE audit_log (trigger)
- even the OWNER cannot DELETE audit_log (trigger)
- even the OWNER cannot TRUNCATE audit_log (trigger)
- audit rows record the transaction id automatically
- audit action names must look like entity.verb
- audit actor_type=user requires actor_user_id
- API can write a webhook event and its raw body
- duplicate webhook delivery is absorbed by ON CONFLICT DO NOTHING
- duplicate webhook without ON CONFLICT hits the unique key
- API cannot READ raw webhook bodies
- worker can read raw webhook bodies
- API cannot read stored import files
- worker can update event processing state only
- event payload is frozen even for the worker
- RLS: API may insert INTERNAL records with origin=api
- RLS: API cannot forge PROVIDER records
- RLS: API cannot forge BANK records
- RLS: API cannot insert an internal record claiming origin=webhook
- RLS: worker may insert provider records
- API cannot UPDATE match_item (a trigger owns is_active)
- API cannot change a record's amount (column grant)
- API cannot DELETE exceptions
- read-only role cannot write
- read-only role can read records
- read-only role cannot read credentials tables
- read-only role cannot SELECT * from user (column grants)
- read-only role can read allowed user columns
- worker cannot modify users
- API cannot create tables
- API cannot disable triggers (not the owner)
- API role is not a member of the owner role (cannot SET ROLE to it)
- API cannot bypass RLS or change session_replication_role
- reference numbers cannot be set by hand
- worker can record a heartbeat
- API can read worker health
- API cannot write worker heartbeats
- worker can update sync state for a provider account
- API cannot write sync state
- sync state cannot be created for a bank account

**D. Concurrency race** (2)

- fixtures for the race
- race: exactly 1 of 20 writers committed (succeeded=1, active matches=1, orphan matches=0)

Total: 84 checks, 0 failures.

### 9.2 "User A cannot see or change user B's data": the API-level checks still to write

This system is single-tenant and every analyst legitimately sees every exception, so the cross-user risks are different from a multi-tenant app. They are about **roles**, **credentials** and **who may act**. These cannot run until the API exists. Write them as Fastify `inject()` tests with two or three seeded users (Viewer, Analyst, Analyst 2, Admin) in the slice where each route is built.

| # | Check | Expected |
| --- | --- | --- |
| 1 | No session calls any `/api/v1` route (except sign-in and webhooks) | 401 |
| 2 | Viewer calls each mutating route (match, unreconcile, assign, resolve, import, void) | 403 and no row or audit change |
| 3 | Analyst calls each Admin route (users, roles, rules, simulator, fault injection, dead-job retry) | 403 |
| 4 | A deactivated user (`isActive = false`) with a previously valid cookie | 401 or 403 on the next request |
| 5 | No API response ever contains `account.password`, session tokens or `provider_event_raw` bytes (search every response body in the test suite) | none found |
| 6 | Analyst A resolves an exception using a stale `version` after Analyst B updated it | 409 with code `VERSION_CONFLICT`, nothing changed |
| 7 | Analyst tries to resolve an exception without a note, or manually match without a reason | 422 with a stable error code |
| 8 | Maker-checker (when built): the creator tries to approve their own adjustment | rejected by the API and, independently, by the database CHECK |
| 9 | An analyst tries to approve then immediately act, by calling two routes with the same session | the approval still requires a different user |
| 10 | Webhook with a bad or missing signature | 401, no `provider_event` row |
| 11 | Same signed webhook twice, and out of order | one `provider_event`, same final projection |
| 12 | Simulator routes with `SIMULATOR_ENABLED=false`, even as Admin | 404 |
| 13 | Upload over the size limit, wrong type, and the same file twice | rejected, rejected, 409 |
| 14 | Direct database connection as `recon_api` attempting to read `provider_event_raw`, forge a provider record, update or delete audit rows | all denied (already covered in 9.1) |
| 15 | Every use case in `application`: the audit row's `before`, `after`, actor and reason match what actually changed | assert content, not just existence |

## 10. Open items and things to verify

| Item | Why it matters | Where to settle it |
| --- | --- | --- |
| ~~Better Auth's generated table and column names~~ (assumed `user`, `session`, `account`, `verification`, camelCase columns, plus `role` and `isActive`) | Migrations 0003 and 0012 and the seed reference them | Settled in Spike 3C (T0b.3): names match, `role` and `isActive` are additional fields, and the stub lacked columns that `20261204000140_auth_real_tables` adds. Migration 0003's CHECK and the 0012 grants hold on the real tables (RESULT.md, 3C) |
| Prisma 7 support for partial unique indexes, CHECK constraints, generated columns and composite foreign keys | Decides which parts must stay custom SQL | Settled in T0.4 (ADR 0004, `docs/prisma-drift.md`) |
| Runtime privileges pg-boss needs for the API (send-only) and worker | The grants in 0012 cover only our tables, not the `pgboss` schema | Settled in Spike 2 (T0b.11): data privileges only (ARCHITECTURE.md section 3.6). The production migration is T3.6 |
| Re-run the whole suite on the pinned PostgreSQL (17 or newer) | Tested here on 16.15; **done in T0.4: 84 of 84 on PostgreSQL 17** | Closed |
| Throughput cost of the audit guard and of row locks on immutable records | Added work per match | Row locks measured in Spike 1 (ADR 0017); the audit guard was not in the spike and is measured in T4b.5 |
| Retention periods for raw webhook bodies, uploaded files, import rows, idempotency keys | The lifecycle section gives example periods, not decisions | T13.13 (before a live demo) |
| Tamper evidence beyond append-only (hash chain or external log shipping) | The owner and superusers can still alter audit history | Post-MVP |
| `uuid` v4 versus time-ordered ids | Index locality, only at larger scale | Post-MVP |

## 11. Amendments to ARCHITECTURE.md (already applied)

1. **Schema layout:** application tables live in `public`, pg-boss in its own `pgboss` schema. (The earlier `app` schema was dropped to keep Prisma and Better Auth configuration simple.)
2. **The core uniqueness index is on `(source_record_id, leg)`, not `source_record_id`.** A provider payment is legitimately active in two legs. Sections 3.8 and Spike 1 are corrected.
3. **Spike 1 gains a fifth strategy:** `pg_advisory_xact_lock` keyed by record id, because the records are immutable and row locks rewrite tuple headers for no benefit.
4. **Audit protection is stronger than described:** besides the INSERT-and-SELECT-only role and the UPDATE/DELETE trigger, there is a TRUNCATE trigger and a deferred guard that requires an audit row in the same transaction.

## 11b. Added after Prompt 4 (UI contract)

Migration 0013 adds reference numbers (`EXC-0001`, `MTH-0001`, `IMP-0001` in the UI), `provider_sync_state` and `worker_heartbeat`. The dashboard "three rulers" query is specified in BACKEND_CONTRACT.md and tested against the seed with hand-computed totals. Nothing from sections 1 to 12 was weakened.

## 12. What the tests caught in the first draft

These were real defects in my own first version of the SQL, found by running it. They are the same kinds of mistakes AI-generated and hand-written schemas commonly contain, so check for them in your own code too.

1. **CHECK constraints silently pass on NULL.** `CHECK (length(btrim(reason)) > 0)` accepts a NULL reason, so "a manual match requires a reason" was not enforced, nor were reversal reasons, void reasons or resolution notes. Fixed with `coalesce(..., 0)` everywhere, and NULL test cases added.
2. **Generated columns are NULL inside BEFORE triggers.** My generic "only these columns may change" trigger compared whole rows. Because `difference_minor` is computed after BEFORE triggers, every legitimate match update was rejected, and, worse, one "this edit must be blocked" test passed for the wrong reason. Fixed by exempting generated columns, with tests for both a valid change and a blocked one.
3. **A uniqueness rule that was too strict.** The first design (one active match per record) would have blocked the normal case of a payment appearing in two legs. Fixed by keying on leg (decision 3 in section 1).
4. **Tests that passed by accident.** One test ("API cannot become the owner role") was meaningless because a superuser session can always switch roles. It was replaced by a catalog check on role membership. Lesson: also try to make each test fail on purpose.

## 13. Files delivered with this document

`db-kit/` contains `migrations/` (0001 to 0013 and `seed_dev.sql`), `test/` (`apply.sh`, `run_tests.sh` and a stub of the Better Auth tables for testing only), and a short README. The scripts were run in my sandbox using the local `postgres` superuser; adapt the `su postgres -c "psql ..."` calls to your own connection (any superuser on a scratch database named `recon`). In the repository the kit lives in `db-kit/`; `test/run_tests.sh` reads its database name from `SUITE_DB` (default `recon`), and `pnpm db:suite` runs it on a Prisma-built scratch database (ADR 0004).
