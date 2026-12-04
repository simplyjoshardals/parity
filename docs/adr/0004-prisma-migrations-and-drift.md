# ADR 0004: Applying the db-kit SQL through Prisma migrations

Status: Accepted, 4 Dec 2026 (task T0.4). Phase 1 verified; phase 2 (the Prisma commands) is run
on a developer machine and recorded in `docs/prisma-drift.md`.

## Context

The schema is written as SQL (DATA_MODEL.md section 4, and the same files in `db-kit/`) because
most of what makes it safe is outside Prisma's vocabulary: CHECK constraints, partial unique
indexes, triggers, generated columns, row level security and grants. BUILD_PLAN T0.4 says to apply
that SQL through Prisma migrations, SQL first, and then derive the models with `prisma db pull`.
DATA_MODEL 8.2 had described the opposite order (model first), so the two documents disagreed.

## Decisions

1. **SQL first.** The kit SQL is the authoritative DDL. Models in `schema.prisma` are derived from
   the database with `prisma db pull`. DATA_MODEL 8.2 is rewritten to say so.
2. **One migration folder per kit file, created by hand.** `prisma migrate dev --create-only` needs a
   shadow database, and the owner login cannot create databases (ADR 0003). Hand-made folders are
   applied with `prisma migrate deploy`, which needs no shadow database. `migrate dev` must not be
   used on this database.
3. **Folder names** are timestamp-style so Prisma sorts them. The last digits are ten times the
   db-kit number, which leaves room for the placeholder:

   | Folder | Kit file |
   | --- | --- |
   | `20261204000020_enums` | `0002_enums` |
   | `20261204000025_auth_placeholder` | `test/00_stub_auth.sql` (see 5) |
   | `20261204000030_auth_constraints` | `0003_auth_constraints` |
   | `20261204000040_reference_tables` to `20261204000130_ui_contract` | `0004` to `0013` |

   Migration 0001 (roles) stays an infrastructure step run by a superuser, as in ADR 0002.
4. **Each migration is wrapped:** `SET ROLE recon_owner;` first and `RESET ROLE;` last, with the kit
   SQL unchanged between `-- >>> db-kit begin` and `-- <<< db-kit end`. The migration login is
   `recon_owner_login`, and without `SET ROLE` every table, enum and SECURITY DEFINER function
   (0010, 0012) would belong to the login instead of `recon_owner`. `RESET ROLE` hands the session
   back before Prisma writes its own row into `_prisma_migrations` (a table the login owns, which
   `recon_owner` has no rights on). Phase 1 proved the wrapper: everything in `public` belongs to
   `recon_owner`, and the schema dump is identical to the kit's own build (2,681 lines).
5. **Placeholder auth tables (D1).** Migration 0003 and later foreign keys need a `user` table, but
   Better Auth's real tables arrive with Spike 3 (T0b.3). A migration holding the kit's test stub
   stands in. It is labelled TEMPORARY, and T0b.3 replaces it through a follow-up migration.
6. **The kit lives in the repo (D3)** as `db-kit/`, because T0.5 runs the suite in CI. Three copies
   of the schema SQL now exist (DATA_MODEL.md, `db-kit/`, the Prisma migrations). Tests in
   `packages/db/test/migrations.test.ts` keep them identical. The Prisma migrations are the source
   of truth from here on.
7. **One local change to the kit:** `db-kit/test/run_tests.sh` takes its database name from
   `SUITE_DB` (default `recon`, so the kit's own `run_all.sh` behaves as before). The suite
   hard-codes the name in four places, inserts fixtures and never cleans up, so it can run once per
   fresh build and must never run on the dev database.
8. **The seed stays outside the migration history (D4):** `db-kit/migrations/seed_dev.sql` is
   development data, loaded by a script.
9. **`pnpm db:suite`** drops and recreates the scratch database `recon_suite`, applies 0001, runs
   `prisma migrate deploy` against it, loads the seed and runs the 84 checks. The kit's script
   exits 0 even when checks fail, so success is decided from its `RESULT` line and must be exactly
   84 passed. Flags: `--build-only`, `--tests-only`, `--mutate <name>` (named schema changes for
   the drift experiments) and `--prisma <args>` (the Prisma CLI pointed at the scratch database).
   `pnpm db:migrate` applies the migrations to the dev database.

## Consequences

- **Measured in phase 1 (PostgreSQL 16):** the 84 checks pass on a database built the way Prisma
  will build it, and they notice most removals of safety objects (a CHECK, a partial index, a
  trigger, a policy, RLS) but **not** the removal of a generated-column expression. Details are in
  `docs/prisma-drift.md`.
- **Not yet verified:** everything that needs Prisma's engine, which could not be downloaded where
  this was built: `migrate deploy` on these files, whether `SET ROLE` and `RESET ROLE` behave as
  reasoned inside Prisma's session, `db pull`, and what `migrate diff` can and cannot see.
- `pnpm db:suite` runs the suite through `docker compose exec`. T0.5 needs a variant that talks to a
  CI Postgres service directly.
- When Spike 3 replaces the placeholder, `pnpm db:suite` must still report 84 passed.
