-- db-kit migrations/0011_indexes.sql, applied through Prisma (see docs/adr/0004-prisma-migrations-and-drift.md).
-- The SQL between the markers is that kit file, unchanged. Only the wrapper is added: this file
-- runs as recon_owner_login, so SET ROLE makes recon_owner own what it creates, and RESET ROLE
-- hands the session back before Prisma records the migration in _prisma_migrations.
SET ROLE recon_owner;
-- >>> db-kit begin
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
-- <<< db-kit end
RESET ROLE;
