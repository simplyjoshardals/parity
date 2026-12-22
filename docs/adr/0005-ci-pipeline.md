# ADR 0005: CI pipeline

Status: Accepted, 5 Dec 2026 (task T0.5)

## Context

BUILD_PLAN T0.5 asks for GitHub Actions that run install, lint, type-check, unit tests and the
db-kit suite against a Postgres container. `docs/prisma-drift.md` ("CI rule for T0.5") adds the
Prisma drift check, because `migrate diff` and the 84 checks each catch what the other misses.
ADR 0004 expected T0.5 to need a variant of `pnpm db:suite` that talks to a CI Postgres directly.

## Decisions

1. **The database job starts the repo's own Compose database, not a `services:` container.** A
   GitHub service container starts before the repository is checked out, so it cannot mount
   `infra/postgres/init` (roles, login roles) or `db-kit`. `run-suite.ts` also runs every `psql`
   command through `docker compose exec db`. A real service container would have meant redoing the
   init steps from the runner and keeping a second code path in `run-suite.ts`. With Compose, CI
   uses the same image (`postgres:17.12` since T0b.14), init scripts and roles as a developer machine, and
   `pnpm db:suite` runs unchanged. `.env` is copied from `.env.example`: the placeholder passwords
   are enough for a database that lives for one job. This replaces the variant ADR 0004 expected.
2. **Two jobs, in parallel.** `static` (lint, type-check, unit tests) needs no Docker and reports
   in a couple of minutes. `database` (build, drift check, 84 checks) is slower and fails for
   different reasons. Cost: the install runs twice, softened by the pnpm store cache.
3. **The database job runs build, then drift check, then the 84 checks.** The checks insert
   fixture rows, so the drift check runs first, on the same pristine build that
   `docs/prisma-drift.md` measured. The drift check goes through `pnpm db:suite --prisma`, which
   points the Prisma CLI at the scratch database `recon_suite`, never the dev database.
   Update, T0.8 (ADR 0008): `pnpm test:db` runs between the drift check and the 84 checks, on the
   same pristine build. It only reads or rolls back, but the checks' fixtures change what it counts.
4. **Tool versions come from the repo.** Node from `.nvmrc`, pnpm from `packageManager`, so CI
   cannot drift from a developer machine. The runner image is named (`ubuntu-24.04`), not
   `ubuntu-latest`, so a runner upgrade is a reviewed change.
5. **Actions are pinned to full commit SHAs**, with the release in a comment, in the spirit of the
   exact versions in `pnpm-workspace.yaml`. `actions/setup-node` is pinned to v7.1.0 rather than
   v7.2.0, which was only three days old: the same reasoning as ADR 0001 decision 8.
6. **Least privilege.** `permissions: contents: read`, `persist-credentials: false` on checkout, a
   timeout on each job, and a newer push to the same ref cancels the older run.
7. **The workflow is guarded by `packages/db/test/ci-workflow.test.ts`.** It reads the YAML as
   text (no new dependency) and fails if an action is unpinned, a step is dropped or reordered,
   `--exit-code` is lost, a second Postgres definition appears, or the token gains write access.
   It cannot prove a push goes green.

## Not in T0.5

- **The checksum guard** for applied migrations. Proposed in `docs/prisma-drift.md`, outside this
  slice, and its checksum formula is still unverified.
- **A Node 26 job.** ARCHITECTURE.md wants Prisma 7 and Better Auth confirmed on 24 and 26. CI runs
  Node 24 only. A separate, non-blocking job would be the natural way to add it.
- **A Prettier check.** If one is added, check line endings first: `packages/db/prisma.config.ts`
  had CRLF endings in the snapshot this was written from, and Prettier expects LF.
- **`pnpm db:verify`** (the 29 role and privilege checks), a **dependency audit**, and **caching
  Prisma's engine download**.

## Consequences

- `pnpm-lock.yaml` must be committed, because CI installs with `--frozen-lockfile`.
- Every install downloads Prisma's schema engine (`prisma generate` runs in `postinstall`). If that
  download is unavailable, both jobs fail at install.
- Docker Hub could rate-limit the `postgres:17.12` pull. A re-run is the fix.
- A push to a branch with an open pull request starts two runs (the `push` and `pull_request`
  events have different refs, so the cancel rule does not join them). On a private repository
  that doubles the minutes used.
- Still unguarded, as before: a revoked grant, and the other gaps listed in `docs/prisma-drift.md`.

## Verification

Checked without GitHub: the guard test passes and fails for each of six deliberate breakages,
`actionlint` 1.7.12 reports nothing, ESLint passes, and pnpm forwards
`--prisma migrate diff ... --exit-code` to `run-suite.ts` intact.

First run on GitHub (5 Dec 2026): both jobs, `static` and `database`, went green, and the branch
was then merged. A green `database` job means every step in it passed: the scratch database
built, the drift check exited 0 (no difference), and the suite reported exactly 84 passed (the
job fails on any other count, see `judgeSuite` in `packages/db/scripts/suite-helpers.ts`). The
log lines themselves were not copied here.
