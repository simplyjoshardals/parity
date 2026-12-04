-- db-kit migrations/0007_matching.sql, applied through Prisma (see docs/adr/0004-prisma-migrations-and-drift.md).
-- The SQL between the markers is that kit file, unchanged. Only the wrapper is added: this file
-- runs as recon_owner_login, so SET ROLE makes recon_owner own what it creates, and RESET ROLE
-- hands the session back before Prisma records the migration in _prisma_migrations.
SET ROLE recon_owner;
-- >>> db-kit begin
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
-- <<< db-kit end
RESET ROLE;
