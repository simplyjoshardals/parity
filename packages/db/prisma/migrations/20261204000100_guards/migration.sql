-- db-kit migrations/0010_guards.sql, applied through Prisma (see docs/adr/0004-prisma-migrations-and-drift.md).
-- The SQL between the markers is that kit file, unchanged. Only the wrapper is added: this file
-- runs as recon_owner_login, so SET ROLE makes recon_owner own what it creates, and RESET ROLE
-- hands the session back before Prisma records the migration in _prisma_migrations.
SET ROLE recon_owner;
-- >>> db-kit begin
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
-- <<< db-kit end
RESET ROLE;
