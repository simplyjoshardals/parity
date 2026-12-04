-- db-kit migrations/0012_rls_and_grants.sql, applied through Prisma (see docs/adr/0004-prisma-migrations-and-drift.md).
-- The SQL between the markers is that kit file, unchanged. Only the wrapper is added: this file
-- runs as recon_owner_login, so SET ROLE makes recon_owner own what it creates, and RESET ROLE
-- hands the session back before Prisma records the migration in _prisma_migrations.
SET ROLE recon_owner;
-- >>> db-kit begin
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
-- <<< db-kit end
RESET ROLE;
