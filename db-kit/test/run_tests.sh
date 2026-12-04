#!/bin/bash
# Security and integrity tests, executed against the real schema as the real roles.
TMP=${TMP:-$(mktemp -d)}
PASS=0; FAIL=0
U() { printf '00000000-0000-4000-8000-%012d' "$1"; }
psqlf() { psql -d "${SUITE_DB:-recon}" -v ON_ERROR_STOP=1 -q -At -f $TMP/t.sql 2>&1; }
# t NAME ROLE EXPECT SQL   (EXPECT = ok | substring of the expected error)
t() {
  local name="$1" role="$2" expect="$3" sql="$4"
  printf 'SET ROLE %s;\n%s\n' "$role" "$sql" > $TMP/t.sql
  local out; out=$(psqlf); local rc=$?
  if [ "$expect" = "ok" ]; then
    if [ $rc -eq 0 ] && ! grep -q "ERROR" <<< "$out"; then PASS=$((PASS+1)); echo "PASS  $name"; else FAIL=$((FAIL+1)); echo "FAIL  $name (expected ok)"; echo "$out" | head -4; fi
  else
    if [ $rc -ne 0 ] && grep -qi -- "$expect" <<< "$out"; then PASS=$((PASS+1)); echo "PASS  $name"; else FAIL=$((FAIL+1)); echo "FAIL  $name (expected error containing: $expect)"; echo "$out" | head -4; fi
  fi
}
audit() { # audit ENTITY_TYPE ID ACTION [ACTOR_USER]
  echo "INSERT INTO audit_log (actor_type, actor_user_id, actor_label, action, entity_type, entity_id, reason) VALUES ('user','${4:-u_ana}','ana@example.test','$3','$1','$2','test');"; }

# ---- fixtures (as owner) ----
t "fixture: users" recon_owner ok "INSERT INTO \"user\" (id,name,email,role) VALUES ('u_ana','Ana','ana@example.test','ANALYST'),('u_bob','Bob','bob@example.test','ANALYST'),('u_adm','Ada','ada@example.test','ADMIN'),('u_vw','Vic','vic@example.test','VIEWER');"
t "user role must be ADMIN/ANALYST/VIEWER" recon_owner "user_role_valid" "INSERT INTO \"user\" (id,name,email,role) VALUES ('u_x','X','x@example.test','SUPERUSER');"

echo "--- A. data invariants on the seed (owner) ---"
t "every active match: left/right item sums equal expected/actual" recon_owner ok "
DO \$\$ DECLARE bad int; BEGIN
 SELECT count(*) INTO bad FROM match m WHERE m.status='active' AND (
   (SELECT coalesce(sum(sign*allocated_minor),0) FROM match_item i WHERE i.match_id=m.id AND side='left')  <> m.expected_minor OR
   (SELECT coalesce(sum(sign*allocated_minor),0) FROM match_item i WHERE i.match_id=m.id AND side='right') <> m.actual_minor);
 IF bad <> 0 THEN RAISE EXCEPTION 'ERROR: % matches have item sums that disagree with expected/actual', bad; END IF; END \$\$;"
t "seed: exactly one match is out of balance (the 150.00 naira one)" recon_owner ok "
DO \$\$ DECLARE n int; d bigint; BEGIN
 SELECT count(*), min(difference_minor) INTO n, d FROM match WHERE difference_minor <> 0;
 IF n <> 1 OR d <> -15000 THEN RAISE EXCEPTION 'ERROR: expected one match with difference -15000, got % / %', n, d; END IF; END \$\$;"
t "unmatched provider payments in leg 1 = the duplicate charge only" recon_owner ok "
DO \$\$ DECLARE ids text; BEGIN
 SELECT string_agg(external_id, ',') INTO ids FROM source_record r WHERE kind='provider_payment'
   AND NOT EXISTS (SELECT 1 FROM match_item i WHERE i.source_record_id=r.id AND i.leg='internal_to_provider' AND i.is_active);
 IF ids <> 'ch_1007b' THEN RAISE EXCEPTION 'ERROR: got %', ids; END IF; END \$\$;"
t "unmatched settlements in leg 3 = stl_005 only" recon_owner ok "
DO \$\$ DECLARE ids text; BEGIN
 SELECT string_agg(external_id, ',') INTO ids FROM source_record r WHERE kind='provider_settlement'
   AND NOT EXISTS (SELECT 1 FROM match_item i WHERE i.source_record_id=r.id AND i.leg='settlement_to_bank' AND i.is_active);
 IF ids <> 'stl_005' THEN RAISE EXCEPTION 'ERROR: got %', ids; END IF; END \$\$;"

t "dashboard rulers: the per-leg query returns the hand-computed totals for the seed" recon_api ok "
DO \$\$ DECLARE got text; BEGIN
 WITH left_anchor AS (
   SELECT i.match_id, min(r.occurred_at) AS anchor FROM match_item i JOIN source_record r ON r.id = i.source_record_id
   WHERE i.side = 'left' GROUP BY i.match_id),
 matched AS (
   SELECT m.leg,
          coalesce(sum(m.expected_minor) FILTER (WHERE m.difference_minor = 0), 0)  AS agreed,
          coalesce(sum(m.expected_minor) FILTER (WHERE m.difference_minor <> 0), 0) AS disputed
   FROM match m JOIN left_anchor a ON a.match_id = m.id
   WHERE m.status = 'active' AND a.anchor >= timestamptz '2026-11-01' AND a.anchor < timestamptz '2026-12-01' GROUP BY m.leg),
 waiting AS (
   SELECT 'internal_to_provider'::match_leg AS leg, coalesce(sum(r.amount_minor), 0) AS waiting FROM source_record r
    WHERE r.kind = 'internal_payment' AND r.voided_at IS NULL AND r.occurred_at >= timestamptz '2026-11-01' AND r.occurred_at < timestamptz '2026-12-01'
      AND NOT EXISTS (SELECT 1 FROM match_item i WHERE i.source_record_id = r.id AND i.leg = 'internal_to_provider' AND i.is_active)
   UNION ALL
   SELECT 'payments_to_settlement'::match_leg, coalesce(sum(r.net_minor), 0) FROM source_record r
    WHERE r.kind = 'provider_payment' AND r.voided_at IS NULL AND r.occurred_at >= timestamptz '2026-11-01' AND r.occurred_at < timestamptz '2026-12-01'
      AND NOT EXISTS (SELECT 1 FROM match_item i WHERE i.source_record_id = r.id AND i.leg = 'payments_to_settlement' AND i.is_active)
   UNION ALL
   SELECT 'settlement_to_bank'::match_leg, coalesce(sum(r.net_minor), 0) FROM source_record r
    WHERE r.kind = 'provider_settlement' AND r.voided_at IS NULL AND r.occurred_at >= timestamptz '2026-11-01' AND r.occurred_at < timestamptz '2026-12-01'
      AND NOT EXISTS (SELECT 1 FROM match_item i WHERE i.source_record_id = r.id AND i.leg = 'settlement_to_bank' AND i.is_active))
 SELECT string_agg(w.leg || ':' || coalesce(m.agreed, 0) || '/' || coalesce(m.disputed, 0) || '/' || w.waiting, ' ' ORDER BY w.leg) INTO got
 FROM waiting w LEFT JOIN matched m USING (leg);
 IF got <> 'internal_to_provider:4300000/0/250000 payments_to_settlement:3492250/0/295500 settlement_to_bank:1916250/985000/591000'
 THEN RAISE EXCEPTION 'ERROR: unexpected ruler totals: %', got; END IF; END \$\$;"
t "reference numbers: exceptions and matches are numbered 1..n without gaps or duplicates" recon_owner ok "
DO \$\$ BEGIN
 IF (SELECT count(DISTINCT number) FROM exception) <> (SELECT count(*) FROM exception) OR (SELECT max(number) FROM exception) <> 4 THEN RAISE EXCEPTION 'ERROR: exception numbers'; END IF;
 IF (SELECT count(DISTINCT number) FROM match) <> (SELECT count(*) FROM match) OR (SELECT max(number) FROM match) <> 18 THEN RAISE EXCEPTION 'ERROR: match numbers'; END IF; END \$\$;"

echo "--- B. integrity rules (as the API role) ---"
t "double match: same record, same leg, second ACTIVE match is rejected" recon_api "match_item_one_active_per_leg" "
BEGIN;
INSERT INTO match (id,leg,method,confidence,currency,expected_minor,actual_minor,created_by_actor) VALUES ('$(U 700)','internal_to_provider','auto',1,'NGN',500000,500000,'test');
INSERT INTO match_item (match_id,leg,source_record_id,side,allocated_minor) VALUES ('$(U 700)','internal_to_provider','$(U 101)','left',500000);
$(audit match "$(U 700)" match.applied)
COMMIT;"
t "same record in a DIFFERENT leg is allowed (provider payment 201 is in legs 1 and 2)" recon_owner ok "
SELECT 1/ (count(*)-1) FROM match_item WHERE source_record_id='$(U 201)' AND is_active;"
t "manual match without a reason is rejected" recon_api "match_check" "
BEGIN;
INSERT INTO match (leg,method,currency,expected_minor,actual_minor,created_by_user_id) VALUES ('internal_to_provider','manual','NGN',1,1,'u_ana');
COMMIT;"
t "manual match with a NULL reason is rejected (CHECK must coalesce)" recon_api "match_check" "
BEGIN; INSERT INTO match (leg,method,currency,expected_minor,actual_minor,created_by_user_id,reason) VALUES ('internal_to_provider','manual','NGN',1,1,'u_ana',NULL); COMMIT;"
t "maker-checker: approver cannot be the creator" recon_api "match_check" "
BEGIN;
INSERT INTO match (leg,method,currency,expected_minor,actual_minor,reason,created_by_user_id,approved_by_user_id,requires_approval)
 VALUES ('internal_to_provider','manual','NGN',1,1,'r','u_ana','u_ana',true);
COMMIT;"
t "audit guard: changing a match without an audit row in the same transaction fails at COMMIT" recon_api "AUDIT_REQUIRED" "
BEGIN;
UPDATE match SET status='reversed', reversed_at=now(), reversed_by_user_id='u_ana', reversal_reason='x', version=version+1 WHERE id='$(U 502)';
COMMIT;"
t "audit guard: the same change WITH an audit row succeeds (reverse match 501)" recon_api ok "
BEGIN;
UPDATE match SET status='reversed', reversed_at=now(), reversed_by_user_id='u_ana', reversal_reason='wrong order matched', version=version+1 WHERE id='$(U 501)';
$(audit match "$(U 501)" match.reversed)
COMMIT;"
t "reversing a match deactivates ALL its items (trigger), freeing the records" recon_owner ok "
DO \$\$ DECLARE n int; BEGIN
 SELECT count(*) INTO n FROM match_item WHERE match_id='$(U 501)' AND is_active;
 IF n <> 0 THEN RAISE EXCEPTION 'ERROR: % items still active', n; END IF;
 SELECT count(*) INTO n FROM match_item WHERE match_id='$(U 501)' AND NOT is_active;
 IF n <> 2 THEN RAISE EXCEPTION 'ERROR: expected 2 inactive items, got %', n; END IF; END \$\$;"
t "after unreconcile the same records can be matched again (manual match, with reason)" recon_api ok "
BEGIN;
INSERT INTO match (id,leg,method,currency,expected_minor,actual_minor,reason,created_by_user_id) VALUES ('$(U 701)','internal_to_provider','manual','NGN',500000,500000,'confirmed with customer receipt','u_ana');
INSERT INTO match_item (match_id,leg,source_record_id,side,allocated_minor) VALUES ('$(U 701)','internal_to_provider','$(U 101)','left',500000),('$(U 701)','internal_to_provider','$(U 201)','right',500000);
$(audit match "$(U 701)" match.applied)
COMMIT;"
t "a reversed match cannot be reactivated" recon_api "cannot be reactivated" "
BEGIN;
UPDATE match SET status='active', reversed_at=NULL, reversed_by_user_id=NULL, reversal_reason=NULL, version=version+1 WHERE id='$(U 501)';
$(audit match "$(U 501)" match.reactivated)
COMMIT;"
t "items cannot be added to a reversed match" recon_api "active match" "
BEGIN; INSERT INTO match_item (match_id,leg,source_record_id,side,allocated_minor) VALUES ('$(U 501)','internal_to_provider','$(U 109)','left',1); COMMIT;"
t "match structure is frozen (cannot change expected_minor)" recon_api "immutable" "
BEGIN; UPDATE match SET expected_minor=1, version=version+1 WHERE id='$(U 503)'; COMMIT;"
t "version rule: update without version+1 is rejected" recon_api "VERSION_MISMATCH" "
BEGIN; UPDATE exception SET priority=1 WHERE id='$(U 603)'; $(audit exception "$(U 603)" exception.updated) COMMIT;"
t "source_record facts are immutable (owner cannot change amount)" recon_owner "immutable" "UPDATE source_record SET amount_minor=1 WHERE id='$(U 102)';"
t "source_record cannot be deleted (even by owner)" recon_owner "append-only" "DELETE FROM source_record WHERE id='$(U 109)';"
t "cannot void a record that has an active match" recon_api "active match" "UPDATE source_record SET voided_at=now(), voided_by_user_id='u_ana', void_reason='bad import' WHERE id='$(U 102)';"
t "can void an unmatched record (with user and reason)" recon_api ok "UPDATE source_record SET voided_at=now(), voided_by_user_id='u_ana', void_reason='imported by mistake' WHERE id='$(U 109)';"
t "cannot void twice" recon_api "already voided" "UPDATE source_record SET voided_at=now(), voided_by_user_id='u_ana', void_reason='again' WHERE id='$(U 109)';"
t "a void needs a non-blank reason" recon_api "source_record_check" "UPDATE source_record SET voided_at=now(), voided_by_user_id='u_ana', void_reason='  ' WHERE id='$(U 208)';"
t "a void with a NULL reason is rejected too (CHECKs pass on NULL unless coalesced)" recon_api "source_record_check" "UPDATE source_record SET voided_at=now(), voided_by_user_id='u_ana', void_reason=NULL WHERE id='$(U 208)';"
t "resolving an exception manually needs a note" recon_api "exception_check" "
BEGIN; UPDATE exception SET status='resolved', resolved_at=now(), resolution_type='written_off', resolved_by_user_id='u_ana', version=version+1 WHERE id='$(U 604)'; $(audit exception "$(U 604)" exception.resolved) COMMIT;"
t "resolving with a NULL note is rejected too" recon_api "exception_check" "
BEGIN; UPDATE exception SET status='resolved', resolved_at=now(), resolution_type='written_off', resolved_by_user_id='u_ana', resolution_note=NULL, version=version+1 WHERE id='$(U 604)'; $(audit exception "$(U 604)" exception.resolved) COMMIT;"
t "assigned status needs an assignee" recon_api "exception_check" "
BEGIN; UPDATE exception SET status='assigned', version=version+1 WHERE id='$(U 604)'; $(audit exception "$(U 604)" exception.assigned) COMMIT;"
t "assign then resolve an exception with note (full lifecycle)" recon_api ok "
BEGIN; UPDATE exception SET status='assigned', assigned_to_user_id='u_bob', assigned_by_user_id='u_ana', assigned_at=now(), version=version+1 WHERE id='$(U 604)'; $(audit exception "$(U 604)" exception.assigned) COMMIT;
BEGIN; UPDATE exception SET status='resolved', resolved_at=now(), resolution_type='bank_error', resolution_note='Bank confirmed credit posted next day', resolved_by_user_id='u_bob', version=version+1 WHERE id='$(U 604)'; $(audit exception "$(U 604)" exception.resolved u_bob) COMMIT;"
t "one OPEN exception per dedupe key" recon_api "exception_one_open_per_key" "
BEGIN; INSERT INTO exception (dedupe_key,category,currency,summary,detected_by) SELECT dedupe_key,category,currency,'dup',detected_by FROM exception WHERE id='$(U 603)'; COMMIT;"
t "after resolution the same dedupe key can be raised again" recon_api ok "
BEGIN; INSERT INTO exception (id,dedupe_key,category,currency,summary,detected_by) SELECT '$(U 610)',dedupe_key,category,currency,'raised again after resolution','test' FROM exception WHERE id='$(U 604)'; $(audit exception "$(U 610)" exception.opened) COMMIT;"
t "provider payment cannot live in an internal account (composite FK)" recon_owner "violates foreign key" "
INSERT INTO source_record (account_id,account_kind,kind,direction,external_id,amount_minor,net_minor,currency,occurred_at,natural_key,origin) VALUES ('$(U 1)','provider','provider_payment','inflow','x1',1,1,'NGN',now(),'k1','api');"
t "record kind must match account kind" recon_owner "source_record_check" "
INSERT INTO source_record (account_id,account_kind,kind,direction,external_id,amount_minor,net_minor,currency,occurred_at,natural_key,origin) VALUES ('$(U 1)','internal','bank_credit','inflow','x2',1,1,'NGN',now(),'k2','api');"
t "lower-case currency rejected" recon_owner "source_record_currency_check" "
INSERT INTO source_record (account_id,account_kind,kind,direction,external_id,amount_minor,net_minor,currency,occurred_at,natural_key,origin) VALUES ('$(U 1)','internal','internal_payment','inflow','x3',1,1,'ngn',now(),'k3','api');"
t "zero amount rejected" recon_owner "source_record_amount_minor_check" "
INSERT INTO source_record (account_id,account_kind,kind,direction,external_id,amount_minor,net_minor,currency,occurred_at,natural_key,origin) VALUES ('$(U 1)','internal','internal_payment','inflow','x4',0,0,'NGN',now(),'k4','api');"
t "same external id cannot be ingested twice for an account" recon_owner "source_record_account_id_kind_external_id_key" "
INSERT INTO source_record (account_id,account_kind,kind,direction,external_id,amount_minor,net_minor,currency,occurred_at,natural_key,origin) VALUES ('$(U 1)','internal','internal_payment','inflow','ORD-1001',1,1,'NGN',now(),'k5','api');"

echo "--- C. privileges, append-only audit, RLS ---"
t "API cannot UPDATE audit_log" recon_api "permission denied" "UPDATE audit_log SET reason='tampered' WHERE id=1;"
t "API cannot DELETE audit_log" recon_api "permission denied" "DELETE FROM audit_log WHERE id=1;"
t "API cannot TRUNCATE audit_log" recon_api "permission denied" "TRUNCATE audit_log;"
t "worker cannot UPDATE audit_log" recon_worker "permission denied" "UPDATE audit_log SET reason='tampered';"
t "even the OWNER cannot UPDATE audit_log (trigger)" recon_owner "append-only" "UPDATE audit_log SET reason='tampered' WHERE id=1;"
t "even the OWNER cannot DELETE audit_log (trigger)" recon_owner "append-only" "DELETE FROM audit_log WHERE id=1;"
t "even the OWNER cannot TRUNCATE audit_log (trigger)" recon_owner "append-only" "TRUNCATE audit_log;"
t "audit rows record the transaction id automatically" recon_owner ok "SELECT 1/count(*) FROM audit_log WHERE txid IS NOT NULL AND txid > 0;"
t "audit action names must look like entity.verb" recon_api "audit_log_action_check" "INSERT INTO audit_log (actor_type,actor_label,action,entity_type,entity_id) VALUES ('system','t','BAD ACTION','x','1');"
t "audit actor_type=user requires actor_user_id" recon_api "audit_log_check" "INSERT INTO audit_log (actor_type,actor_label,action,entity_type,entity_id) VALUES ('user','t','x.y','x','1');"
t "API can write a webhook event and its raw body" recon_api ok "
INSERT INTO provider_event (id,account_id,dedupe_key,event_type,payload) VALUES ('$(U 800)','$(U 2)','charge.success:ch_9001','charge.success','{}');
INSERT INTO provider_event_raw (event_id,raw_body,signature_scheme) VALUES ('$(U 800)','\\x7b7d','paystack-hmac-sha512');"
t "duplicate webhook delivery is absorbed by ON CONFLICT DO NOTHING" recon_api ok "
INSERT INTO provider_event (account_id,dedupe_key,event_type,payload) VALUES ('$(U 2)','charge.success:ch_9001','charge.success','{}') ON CONFLICT (account_id, dedupe_key) DO NOTHING;"
t "duplicate webhook without ON CONFLICT hits the unique key" recon_api "provider_event_account_id_dedupe_key_key" "
INSERT INTO provider_event (account_id,dedupe_key,event_type,payload) VALUES ('$(U 2)','charge.success:ch_9001','charge.success','{}');"
t "API cannot READ raw webhook bodies" recon_api "permission denied" "SELECT count(*) FROM provider_event_raw;"
t "worker can read raw webhook bodies" recon_worker ok "SELECT count(*) FROM provider_event_raw;"
t "API cannot read stored import files" recon_api "permission denied" "SELECT count(*) FROM import_batch_file;"
t "worker can update event processing state only" recon_worker ok "UPDATE provider_event SET status='processed', processed_at=now(), attempts=attempts+1 WHERE id='$(U 800)';"
t "event payload is frozen even for the worker" recon_worker "permission denied" "UPDATE provider_event SET payload='{\"x\":1}' WHERE id='$(U 800)';"
t "RLS: API may insert INTERNAL records with origin=api" recon_api ok "
INSERT INTO source_record (account_id,account_kind,kind,direction,external_id,reference,amount_minor,net_minor,currency,occurred_at,natural_key,origin) VALUES ('$(U 1)','internal','internal_payment','inflow','ORD-2001','ORD-2001',100000,100000,'NGN',now(),'internal_payment:ORD-2001','api');"
t "RLS: API cannot forge PROVIDER records" recon_api "row-level security" "
INSERT INTO source_record (account_id,account_kind,kind,direction,external_id,amount_minor,net_minor,currency,occurred_at,natural_key,origin) VALUES ('$(U 2)','provider','provider_payment','inflow','forged1',100000,100000,'NGN',now(),'provider_payment:forged1','webhook');"
t "RLS: API cannot forge BANK records" recon_api "row-level security" "
INSERT INTO source_record (account_id,account_kind,kind,direction,external_id,amount_minor,net_minor,currency,occurred_at,natural_key,origin) VALUES ('$(U 3)','bank','bank_credit','inflow','forged2',100000,100000,'NGN',now(),'bank_credit:forged2','api');"
t "RLS: API cannot insert an internal record claiming origin=webhook" recon_api "row-level security" "
INSERT INTO source_record (account_id,account_kind,kind,direction,external_id,amount_minor,net_minor,currency,occurred_at,natural_key,origin) VALUES ('$(U 1)','internal','internal_payment','inflow','ORD-2002',100000,100000,'NGN',now(),'internal_payment:ORD-2002','webhook');"
t "RLS: worker may insert provider records" recon_worker ok "
INSERT INTO source_record (account_id,account_kind,kind,direction,external_id,amount_minor,net_minor,currency,occurred_at,natural_key,origin) VALUES ('$(U 2)','provider','provider_payment','inflow','ch_9001',100000,98500,'NGN',now(),'provider_payment:ch_9001','webhook');"
t "API cannot UPDATE match_item (a trigger owns is_active)" recon_api "permission denied" "UPDATE match_item SET is_active=false WHERE id IS NOT NULL;"
t "API cannot change a record's amount (column grant)" recon_api "permission denied" "UPDATE source_record SET amount_minor=1 WHERE id='$(U 102)';"
t "API cannot DELETE exceptions" recon_api "permission denied" "DELETE FROM exception WHERE id='$(U 601)';"
t "read-only role cannot write" recon_readonly "permission denied" "INSERT INTO source_account (kind,name) VALUES ('internal','x');"
t "read-only role can read records" recon_readonly ok "SELECT count(*) FROM source_record;"
t "read-only role cannot read credentials tables" recon_readonly "permission denied" "SELECT count(*) FROM account;"
t "read-only role cannot SELECT * from user (column grants)" recon_readonly "permission denied" "SELECT * FROM \"user\";"
t "read-only role can read allowed user columns" recon_readonly ok "SELECT id, name, email, role FROM \"user\";"
t "worker cannot modify users" recon_worker "permission denied" "UPDATE \"user\" SET role='ADMIN';"
t "API cannot create tables" recon_api "permission denied" "CREATE TABLE sneaky (id int);"
t "API cannot disable triggers (not the owner)" recon_api "must be owner" "ALTER TABLE audit_log DISABLE TRIGGER ALL;"
t "API role is not a member of the owner role (cannot SET ROLE to it)" recon_owner ok "
DO \$\$ BEGIN IF pg_has_role('recon_api','recon_owner','MEMBER') OR pg_has_role('recon_worker','recon_owner','MEMBER') OR pg_has_role('recon_readonly','recon_owner','MEMBER')
 THEN RAISE EXCEPTION 'ERROR: runtime role can become owner'; END IF; END \$\$;"
t "API cannot bypass RLS or change session_replication_role" recon_api "permission denied" "SET session_replication_role = replica;"

t "reference numbers cannot be set by hand" recon_owner "cannot insert a non-DEFAULT value" "INSERT INTO exception (number,dedupe_key,category,currency,summary,detected_by) VALUES (999,'k','other','NGN','x','t');"
t "worker can record a heartbeat" recon_worker ok "INSERT INTO worker_heartbeat (worker_id, started_at, version) VALUES ('worker-1', now(), 'test') ON CONFLICT (worker_id) DO UPDATE SET last_seen_at = now();"
t "API can read worker health" recon_api ok "SELECT count(*) FROM worker_heartbeat WHERE last_seen_at > now() - interval '30 seconds';"
t "API cannot write worker heartbeats" recon_api "permission denied" "INSERT INTO worker_heartbeat (worker_id, started_at) VALUES ('forged', now());"
t "worker can update sync state for a provider account" recon_worker ok "UPDATE provider_sync_state SET last_attempt_at = now(), last_success_at = now(), updated_at = now() WHERE account_id = '$(U 2)';"
t "API cannot write sync state" recon_api "permission denied" "UPDATE provider_sync_state SET last_error = 'x' WHERE account_id = '$(U 2)';"
t "sync state cannot be created for a bank account" recon_owner "violates" "INSERT INTO provider_sync_state (account_id) VALUES ('$(U 3)');"

echo "--- D. race: 20 concurrent writers, no application locking, same two records ---"
t "fixtures for the race" recon_owner ok "
INSERT INTO source_record (id,account_id,account_kind,kind,direction,external_id,amount_minor,net_minor,currency,occurred_at,natural_key,origin) VALUES
 ('$(U 950)','$(U 1)','internal','internal_payment','inflow','RACE-1',700000,700000,'NGN',now(),'internal_payment:RACE-1','api'),
 ('$(U 951)','$(U 2)','provider','provider_payment','inflow','RACE-P1',700000,689500,'NGN',now(),'provider_payment:RACE-P1','webhook');"
cat > $TMP/race.sql << EOF
SET ROLE recon_worker;
BEGIN;
DO \$\$ DECLARE mid uuid; BEGIN
  INSERT INTO match (leg,method,confidence,currency,expected_minor,actual_minor,created_by_actor)
    VALUES ('internal_to_provider','auto',1,'NGN',700000,700000,'race') RETURNING id INTO mid;
  PERFORM pg_sleep(0.3);   -- widen the window so all writers overlap
  INSERT INTO match_item (match_id,leg,source_record_id,side,allocated_minor) VALUES
    (mid,'internal_to_provider','$(U 950)','left',700000),(mid,'internal_to_provider','$(U 951)','right',700000);
  INSERT INTO audit_log (actor_type,actor_label,action,entity_type,entity_id) VALUES ('job','race','match.applied','match',mid::text);
END \$\$;
COMMIT;
EOF
pids=(); for i in $(seq 1 20); do psql -d "${SUITE_DB:-recon}" -v ON_ERROR_STOP=1 -q -f $TMP/race.sql >/dev/null 2>&1 & pids+=($!); done
ok=0; for p in "${pids[@]}"; do wait $p && ok=$((ok+1)); done
active=$(psql -d "${SUITE_DB:-recon}" -tAc "select count(distinct match_id) from match_item where source_record_id='$(U 950)' and leg='internal_to_provider' and is_active")
orphans=$(psql -d "${SUITE_DB:-recon}" -tAc "select count(*) from match where created_by_actor='race' and not exists (select 1 from match_item i where i.match_id=match.id)")
if [ "$ok" = "1" ] && [ "$active" = "1" ] && [ "$orphans" = "0" ]; then PASS=$((PASS+1)); echo "PASS  race: exactly 1 of 20 writers committed (succeeded=$ok, active matches=$active, orphan matches=$orphans)"; else FAIL=$((FAIL+1)); echo "FAIL  race: succeeded=$ok active=$active orphans=$orphans"; fi

echo; echo "RESULT: $PASS passed, $FAIL failed"
