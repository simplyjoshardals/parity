# ADR 0004: Applying the db-kit SQL through Prisma migrations

Status: Accepted, 4 to 5 Dec 2026 (task T0.4). All experiments (E1 to E9) are recorded in
`docs/prisma-drift.md`.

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
   stands in. It is labelled TEMPORARY, and T0b.3 replaces it through a follow-up migration. Done in
   T0b.3: `20261204000140_auth_real_tables` alters the placeholder's tables in place (the placeholder
   stays untouched, because it is applied). It is project-authored, so it is not a db-kit mirror
   and `migrations.test.ts` lists it apart (ADR 0016, part 3C).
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

10. **`schema.prisma` is committed with models, one hand edit and guards.** The models come from
    `prisma db pull`; `source_account.provider_sync_state` is changed to a list because the pulled
    form fails validation. `db pull` also added the `partialIndexes` preview feature, which the 18
    partial indexes need. Tests in `packages/db/test/schema.test.ts` fail if the hand edit, the
    preview feature or any model or partial index goes missing, or if a credential appears.

## Consequences

- **Verified (PostgreSQL 17, Windows, Docker):** `prisma migrate deploy` applies all 13 migrations
  as written, the `SET ROLE` / `RESET ROLE` wrapper works inside Prisma's session, and the 84 checks
  pass on the result. `migrate status` reports up to date.
- **Prisma and the suite detect different things.** `migrate diff` sees columns, indexes, partial
  indexes and generated expressions, but not CHECK constraints, triggers, policies or row level
  security. The 84 checks see the reverse. CI runs both (`docs/prisma-drift.md`).
- **The partial indexes depend on a Prisma preview feature**, so the Prisma version stays pinned
  and an upgrade must re-run `pnpm db:suite` and the `migrate diff` check.
- **Generated and identity columns look writable to Prisma Client.** `match.difference_minor` is
  modelled as a column with a default, and identity columns as `autoincrement()`. Application code
  must treat them as database-owned and never pass them to `create` or `update`.
- **Prisma does not notice an edited, already-applied migration** (`migrate status` and `deploy`
  both report all is well). Our static tests are the only guard; a checksum guard was proposed for
  T0.5 and not built there (ADR 0005). Never edit an applied migration.
- **Prisma sees no grants, policies, triggers or CHECKs**, so the 84 checks must stay in CI.
  A revoked grant is noticed by neither tool.
- **`migrate dev` is stopped by the owner login lacking CREATEDB** (error P3014, no folder
  created). That protection holds only while the login stays `NOCREATEDB`. `db push` has no such
  stop and must not be run here.
- **Never apply `migrate diff --script` output without reading it.** It can propose dropping a
  column, or an invalid `SET DEFAULT` for a generated column.
- **Re-running `db pull` overwrites the hand edit.** Redo it, or the schema fails validation.
- **The kit has two unguarded cases:** a generated column losing its expression (Prisma's diff does
  catch it), and the API losing INSERT on `import_batch_file` (neither tool catches it). Whether to
  add checks is open (DATA_MODEL.md section 9).
- `pnpm db:suite` runs the suite through `docker compose exec`. Updated in T0.5: CI needs no variant,
  because it starts the Compose database and runs this same command (ADR 0005).
- When Spike 3 replaces the placeholder, `pnpm db:suite` must still report 84 passed. (T0b.3 keeps
  `DEFAULT now()` on `updatedAt` so the suite's fixture insert still works. The run is yours: see
  docs/SETUP.md, "3C".)
