-- db-kit migrations/0002_enums.sql, applied through Prisma (see docs/adr/0004-prisma-migrations-and-drift.md).
-- The SQL between the markers is that kit file, unchanged. Only the wrapper is added: this file
-- runs as recon_owner_login, so SET ROLE makes recon_owner own what it creates, and RESET ROLE
-- hands the session back before Prisma records the migration in _prisma_migrations.
SET ROLE recon_owner;
-- >>> db-kit begin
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
-- <<< db-kit end
RESET ROLE;
