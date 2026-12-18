-- Spike 1 (T0b.7, extended in T0b.8). Built by src/setup.ts, which drops the three tables first.
-- Postgres only; the spike database is recon_spike1 and the harness connects as the superuser.
--
-- Kept from docs/DATA_MODEL.md section 4.7: the three-leg rule, the composite foreign key from an
-- item to (match, leg), allocated_minor > 0, is_active, and THE index, match_item_one_active_per_leg.
-- Left out on purpose: enums (leg is text with a CHECK), every column the locking does not read
-- (status, currency, fees, voided_at), the match_item insert-guard and reversal triggers
-- (so nothing here ever flips is_active: a match, once made, stays active), RLS and the runtime
-- roles. The real-code concurrency test (T4b.5) covers those.
--
-- spike_record.version exists ONLY for strategy 2 (optimistic-version, T0b.8). The real
-- source_record has no such column and is immutable; the version of the real schema lives on match
-- (migration 0007). Strategy 1, 3, 4 and 5 never read or write it.

CREATE TABLE spike_record (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  version      integer NOT NULL DEFAULT 1
);

CREATE TABLE spike_match (
  id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  leg text NOT NULL CHECK (leg IN ('internal_to_provider', 'payments_to_settlement', 'settlement_to_bank')),
  UNIQUE (id, leg)
);

CREATE TABLE spike_match_item (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id         uuid NOT NULL,
  leg              text NOT NULL,
  source_record_id uuid NOT NULL REFERENCES spike_record (id),
  allocated_minor  bigint NOT NULL CHECK (allocated_minor > 0),
  is_active        boolean NOT NULL DEFAULT true,
  FOREIGN KEY (match_id, leg) REFERENCES spike_match (id, leg),
  UNIQUE (match_id, source_record_id)
);

-- Within one leg, a record belongs to at most one ACTIVE match. The harness drops this index to
-- prove the locking alone is enough (--index off); the auditor never relies on it.
CREATE UNIQUE INDEX spike_match_item_one_active_per_leg
  ON spike_match_item (source_record_id, leg) WHERE is_active;
