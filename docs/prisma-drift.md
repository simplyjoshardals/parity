# How drift is detected, and what Prisma ignores

Status: **recorded.** Experiments E1 to E9 are done. The Prisma side ran on a developer machine
(Prisma 7.10.1, PostgreSQL 17, Windows, Docker) on 4 to 5 Dec 2026. The db-kit side of each change
was measured in a sandbox on PostgreSQL 16, and the 84 checks also pass on PostgreSQL 17 (E1). See
`docs/adr/0004-prisma-migrations-and-drift.md` for the decisions.

## The result in one paragraph

Prisma's `migrate diff` and the db-kit suite detect **different things, and between them they cover
every change we tried except one** (taking a grant away). `migrate diff` sees columns, ordinary
indexes, partial indexes and generated-column expressions. It does **not** see CHECK constraints,
triggers, row level security, policies or grants. The 84 checks see most of those. Separately,
**Prisma does not notice an edited migration file** after it was applied. So CI must run both
tools plus our own static tests, and a few things stay unguarded (below).

## Three kinds of drift

1. **Migration history:** a migration file is edited after it was applied. **Prisma does not
   notice** (E7). Only our tests do.
2. **Modelled objects:** columns, enums, relations and indexes in the database no longer match
   `schema.prisma`. `migrate diff` notices.
3. **Custom objects:** CHECK constraints, triggers, generated expressions, row level security,
   policies, grants, functions. Split between the two tools (table below).

## What Prisma does with each construct (`db pull`, 26 tables)

| Construct | What Prisma 7.10.1 writes |
| --- | --- |
| Tables, columns, enums, composite foreign keys | Models, enums and relations. One relation needed a hand edit (below) |
| Ordinary indexes | `@@index` |
| **Partial indexes and partial unique indexes** (18) | `where: raw("...")`, and `db pull` adds `previewFeatures = ["partialIndexes"]` to the generator. **Preview feature**: the Prisma version stays pinned |
| `txid_current()` default | `@default(dbgenerated("txid_current()"))` |
| Identity columns (`GENERATED ALWAYS AS IDENTITY`) | `@default(autoincrement())`. The generated types do not say "database-owned" |
| Stored generated column (`match.difference_minor`) | A plain nullable column with `@default(dbgenerated("(actual_minor - expected_minor)"))`. The generated types treat it as writable |
| CHECK constraints (about 70) | Not modelled. Each table gets a `///` comment and the console prints a warning |
| Row level security (`source_record`) | Not modelled. A `///` comment and a console warning |
| Triggers, functions, policies, grants | **Nothing**, no warning and no comment |

Counts that held: 26 tables became 26 models, and all 18 partial indexes in the SQL appear as
`where: raw(...)`. Tests in `packages/db/test/schema.test.ts` keep both true.

## The one required hand edit after `db pull`

The pulled schema fails validation (`P1012`). `provider_sync_state` has `account_id` alone as its
primary key plus a composite foreign key on `(account_id, account_kind)`, so Prisma reads the
relation as one-to-one but the relation fields are not declared unique as a pair. The fix that
needs **no database change** is to make `source_account.provider_sync_state` a list (`[]`)
instead of optional. `schema.prisma` carries a header explaining this, and a test fails if the
edit is lost. **Running `db pull` again overwrites the file and brings the error back.**

## Measured: which tool notices each change

Method: build the scratch database from the migrations, apply one change with
`pnpm db:suite --mutate <name>`, then (a) run `prisma migrate diff --from-config-datasource
--to-schema prisma/schema.prisma --exit-code` and (b) run the 84 checks.

| Change | Prisma `migrate diff` | The 84 checks |
| --- | --- | --- |
| `drop-check`: `user_role_valid` | not seen | caught (1) |
| `drop-partial-index`: `exception_one_open_per_key` | **seen**, correct repair script | caught (1) |
| `drop-trigger`: `audit_log_no_update_delete` | not seen | caught (2) |
| `drop-policy`: `source_record_read` | not seen | caught (5) |
| `disable-rls` on `source_record` | not seen | caught (3) |
| `drop-generated-expression`: `match.difference_minor` | **seen**, but the repair script is wrong (below) | **not caught** |
| `grant-extra`: API can read `import_batch_file` | not seen | caught (1) |
| `revoke-grant`: API loses INSERT on `import_batch_file` | not seen | **not caught: neither tool notices** |
| `add-column` (control) | seen, script drops it | not caught |
| `add-index` (control) | seen, script drops it | not caught |

Baseline: right after `db pull` and the hand edit, `migrate diff` reports **No difference
detected** (exit code 0), and `migrate status` reports "Database schema is up to date!".

## Migration history drift (E7)

After the scratch database was built, a comment line was appended to the already-applied
`20261204000020_enums/migration.sql`. Then:

- `migrate status` said **"Database schema is up to date!"**
- `migrate deploy` said **"No pending migrations to apply."**

So Prisma's `status` and `deploy` do **not** compare an applied migration file with what was
applied. Prisma stores a checksum per migration in `_prisma_migrations`, but these commands did not
use it to complain. (`migrate dev`, which may behave differently, cannot run here: see E9.)

What guards history today: `packages/db/test/migrations.test.ts` fails if a migration file stops
matching the db-kit SQL and DATA_MODEL.md. That catches an edit unless the kit and the document
are edited to match. A checksum guard (compare `_prisma_migrations.checksum` with a hash of each
file) would close it properly. **It was proposed for T0.5 but not built (it was outside
the slice), and the checksum formula is not yet verified.** The rule until then: never edit an applied migration, add a new one.

## `migrate dev` and `db push` (E9)

`prisma migrate dev --create-only` against the scratch database stopped with **P3014: "Prisma
Migrate could not create the shadow database ... permission denied to create database"** and
created no folder. That is a safe stop, but it depends on `recon_owner_login` staying `NOCREATEDB`.

`prisma db push` was **not tested**. It needs no shadow database, so nothing stops it the same
way, and it would run DDL as the owner login (objects owned by the login, not `recon_owner`). Do
not run it on this database.

## Do not apply `migrate diff --script` blindly

It prints the SQL that would make the database match `schema.prisma`, and that is sometimes
destructive or wrong:

- For `add-column` it proposes `ALTER TABLE "exception" DROP COLUMN "drift_probe"`.
- For `drop-generated-expression` it proposes `ALTER COLUMN "difference_minor" SET DEFAULT
  (actual_minor - expected_minor)`, which PostgreSQL rejects (a default cannot refer to other
  columns). Prisma models the generated column as a default, so it cannot say how to restore one.

Use the diff to **detect**. Repair drift by writing a migration by hand.

## What stays unguarded

- **A revoked grant** (`revoke-grant`): neither Prisma nor the 84 checks notice. It fails loudly in
  the application, so it is low risk, but nothing in CI catches it.
- **A generated column losing its expression:** the 84 checks do not notice. Prisma does, so CI
  catches it through `migrate diff`.
- **An edited applied migration:** only our static tests notice, and only if the kit and
  DATA_MODEL.md were not edited to match.
- **Functions and SECURITY DEFINER bodies:** not tested at all. Prisma writes nothing about them.

Adding a check for the first two is a decision for DATA_MODEL.md section 9 (it would change the
count of 84, which `EXPECTED_CHECKS` and several documents state).

## CI rule for T0.5

Implemented in `.github/workflows/ci.yml` (T0.5, `docs/adr/0005-ci-pipeline.md`): steps 1 to 3 run on
every push. The `database` job builds the scratch database, runs the drift check on that pristine
build, then runs the 84 checks (the checks insert fixture rows, so they run last). The `static` job
runs the unit tests. Step 4 is still only proposed.

1. Build a fresh database with `prisma migrate deploy` and run the 84 checks on it.
2. On a database built by `migrate deploy`, run `prisma migrate diff --from-config-datasource
   --to-schema prisma/schema.prisma --exit-code` and require exit code 0.
3. Run the unit tests, which include the migration and schema guards.
4. Proposed: a checksum guard for applied migrations (see above).

Steps 1 and 2 guard different things (table above). Dropping either leaves a hole.

## Experiments run

| Step | What | Outcome |
| --- | --- | --- |
| E1 | `pnpm db:suite` | 13 migrations applied by `migrate deploy`, 84 of 84 pass on PostgreSQL 17 |
| E2 | `migrate status` | "Database schema is up to date!" |
| E3 | `db pull` | 26 models, warnings for CHECKs and RLS only, invalid until one hand edit |
| E4 | `generate`, typecheck, tests | Pass after the hand edit |
| E5 | `migrate diff --exit-code` | "No difference detected", exit 0 |
| E6 | 8 changes, then `migrate diff` | Table above |
| E6b | 2 grant changes | Prisma sees neither; `revoke-grant` is not caught by the suite either |
| E7 | edit an applied migration | Prisma notices nothing |
| E8 | `pnpm db:migrate`, `pnpm db:check` | Dev database migrated, 9 of 9 pass |
| E9 | `migrate dev --create-only` | Refused with P3014, no folder created |
