# How drift is detected, and what Prisma ignores

Status: **phase 1 measured, phase 2 pending.** Phase 1 (the db-kit suite's side) was measured on
PostgreSQL 16 on 4 Dec 2026. Phase 2 (Prisma's side) needs Prisma's engine and is run on a
developer machine with the commands below. Until phase 2 is filled in, nothing here claims to know
what Prisma does. See `docs/adr/0004-prisma-migrations-and-drift.md` for the decisions.

## Three kinds of drift

1. **Migration history:** the migration files no longer match what was applied (a file was edited,
   or the database was changed by hand). Prisma records a checksum per migration in
   `_prisma_migrations`.
2. **Modelled objects:** tables, columns, enums, relations and ordinary indexes in the database no
   longer match `schema.prisma`.
3. **Custom objects Prisma cannot model:** CHECK constraints, partial index predicates, triggers,
   generated-column expressions, row level security, grants, functions. These are the objects
   that make the design safe.

## Measured: what the db-kit suite notices (phase 1)

Method: build the scratch database, apply one change with `pnpm db:suite --mutate <name>`, run the
84 checks on it.

| Change | Result |
| --- | --- |
| `drop-check`: drop `user_role_valid` | caught, 1 check fails |
| `drop-partial-index`: drop `exception_one_open_per_key` | caught, 1 check fails |
| `drop-trigger`: drop `audit_log_no_update_delete` | caught, 2 checks fail |
| `drop-policy`: drop `source_record_read` | caught, 5 checks fail |
| `disable-rls`: disable RLS on `source_record` | caught, 3 checks fail |
| `drop-generated-expression`: `match.difference_minor` becomes a plain column | **not caught, 84 of 84 pass** |
| `add-column`, `add-index` (controls: extra, harmless objects) | not caught, 84 of 84 pass |

What this says: the suite is a good detector for **removed** safety objects, and a blind spot for
extra objects and for a generated column losing its expression. The blind spot is a missing check
in the kit, not a Prisma matter. Whether it deserves a new check is an open question for
DATA_MODEL.md section 9.

Also measured in phase 1: applying 0001 and the 13 migration files as `recon_owner_login`, one
session per file, gives a schema dump identical to the kit's own build, and every table, enum and
function in `public` that is not part of `pgcrypto` belongs to `recon_owner`.

## Phase 2: what Prisma sees (to run and record)

Prerequisites: the database is up (`docker compose up -d --wait db`) and `.env` has both URLs.
`pnpm db:suite --prisma <args>` runs the Prisma CLI against the scratch database `recon_suite`.
Paste the console output of every step back; do not summarise it.

| Step | Command | What to record |
| --- | --- | --- |
| E1 | `pnpm db:suite` | Does `prisma migrate deploy` apply all 13 migrations? Does it end with `PASS` (84 checks)? Any error from `SET ROLE` or `RESET ROLE`? |
| E2 | `pnpm db:suite --prisma migrate status` | The status text |
| E3 | `pnpm db:suite --prisma db pull` | Warnings Prisma prints; which constructs it reports as unsupported or ignored. Check that the generator block (output path) in `schema.prisma` survived; send the new `schema.prisma` |
| E4 | `pnpm db:generate`, then `pnpm -r typecheck` and `pnpm test` | Do they still pass with the pulled models? |
| E5 | `pnpm db:suite --prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` | Exit code (0 empty, 2 not empty) and the text, right after the pull |
| E6 | For each of the 8 changes in the table above: `pnpm db:suite --build-only`, then `pnpm db:suite --mutate <name>`, then the E5 command, then the E5 command again with `--script` added | Per change: the exit code, and whether Prisma noticed. `--script` only prints SQL, it does not run it |
| E7 | Add a comment line to `packages/db/prisma/migrations/20261204000020_enums/migration.sql`, run `pnpm db:suite --prisma migrate status`, then `pnpm db:suite --prisma migrate deploy`, then undo the edit | Does Prisma notice that an applied migration was edited? |
| E8 | `pnpm db:migrate` (dev database), then `pnpm db:check` | The 9 checks of T0.3 still pass on a migrated dev database |
| E9 (optional) | `pnpm db:suite --prisma migrate dev --create-only --name probe` | Expect a refusal because the owner login cannot create a shadow database. If a new folder appears under `prisma/migrations`, delete it |

## What goes here once phase 2 is done

1. The measured table: for each kind of drift, which tool notices it (`migrate status`,
   `migrate diff`, the 84 checks) and which does not.
2. The CI rule that follows from it (T0.5): which commands run, and what each one guards.
3. The list of what Prisma ignores, taken from the E3 warnings and the E6 results.

## Documents to revisit when phase 2 is done

- `UI_SLICES.md`: the slice 0 check says `prisma migrate diff` shows no drift in CI. That wording
  may need to change if `migrate diff` cannot see custom objects.
- `BUILD_PLAN.md`: the risk register row "Prisma 7 with the custom SQL" (still "Not verified").
- `DATA_MODEL.md` 8.2: the "Unverified" paragraph, and section 9 if a check is added for the
  generated-column blind spot.
- `ARCHITECTURE.md`: the verification log.
