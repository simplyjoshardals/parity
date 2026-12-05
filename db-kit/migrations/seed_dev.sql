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
