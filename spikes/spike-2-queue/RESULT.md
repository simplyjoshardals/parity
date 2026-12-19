# Spike 2, part 2A (T0b.9): atomic enqueue with pg-boss and Prisma

Question (ARCHITECTURE.md section 9, Spike 2): inside one `prisma.$transaction`, can a business row
and a pg-boss job be written so that both exist after commit and neither exists after rollback?

Scope: scenarios 1 (commit), 2 (rollback) and 8 (environment compatibility). Scenarios 3 to 5 are
T0b.10, 6, 7 and 9 are T0b.11, and part B (the outbox) with the ADR is T0b.12. This task has no ADR
of its own: the Spike 2 ADR is written in T0b.12, with measurements from all four tasks.

## Result

Scenarios 1 and 2 pass: **commit leaves the row and the job, rollback leaves neither.** Evidence is
`test/spike-2.db.test.ts` (7 tests). It counts rows with plain SQL on `spike_order` and
`pgboss.job`, not through the pg-boss API, and reads from a second connection.

| Test                   | What it proves                                                                                                                                                              |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| commit                 | One `spike_order` row and one `pgboss.job` row (state `created`); the payload round-trips through `getJobById`.                                                             |
| rollback after send    | A job id was handed out inside the transaction (the hook saw it), then the transaction threw. No row, no job by that id, no job by payload. **This is the Done-when line.** |
| enqueue failure        | `send` to a queue that was never created throws; the business row is rolled back with it.                                                                                   |
| business failure first | A duplicate `ref` (unique violation, Prisma `P2002`) aborts before a second job exists.                                                                                     |
| visibility             | While the transaction is open, a second connection sees 0 rows and 0 jobs; after commit it sees both.                                                                       |
| negative control       | `send` without `db: fromPrisma(tx)` then rollback leaves an orphan job. This is why the rollback test means something.                                                      |
| no error events        | pg-boss emitted no `error` event during the run.                                                                                                                            |

Mutation check (done once by hand, not kept in the suite): removing `db: fromPrisma(tx)` from
`createOrderWithJob` makes the rollback test and the visibility test fail (an orphan job, and a job
visible before commit). The other five still pass, as they should.

## Findings

1. `fromPrisma(tx)` is a thin wrapper: it runs pg-boss's SQL through `tx.$queryRawUnsafe` (read in
   `pg-boss/dist/adapters/prisma.js`). So a `send` with it uses the **transaction's connection**, not
   pg-boss's own pool. The pg-boss pool is used by `start()`, `createQueue` and everything outside
   the transaction.
2. **A queue must exist before the first `send`.** `start()` installs the schema but does not create
   your queues: a `send` to an uncreated queue throws `Queue <name> does not exist`. In the design the
   API is send-only, so someone else must create the queues (the worker at start-up, or a privileged
   migration step). Decide in T0b.11.
3. `send` is typed `Promise<string | null>`. `createOrderWithJob` treats `null` as a failure
   (`no_job_created`) and aborts the transaction, so a business row meant to have a job never commits
   without one. A `null` was not provoked in these tests (no singleton or dedupe options are used
   yet); T0b.10 covers duplicate enqueue.
4. Errors from inside the transaction are told apart by type, not by message: `duplicate_ref`,
   `enqueue_failed`, `no_job_created`, `transaction_failed` (`src/enqueue.ts`).
5. A fresh `boss.start()` on an empty schema installed pg-boss schema version 48. The spike database
   login is the superuser and `pgcrypto` is created by the test setup. The runtime-role privilege plan
   (scenario 7) is not tested here.

## Versions (scenario 8)

Pinned in `pnpm-workspace.yaml` (exact, like every other tool):

| Package                                                  | Version                                                                              |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `pg-boss`                                                | 12.40.1 (published 1 Dec 2026; requires Node 22.12 or newer, PostgreSQL 13 or newer) |
| `prisma`, `@prisma/client`, `@prisma/adapter-pg`         | 7.10.1                                                                               |
| `pg` (pg-boss's driver, also used by the Prisma adapter) | 8.23.1, one shared copy                                                              |
| `vitest`                                                 | 5.1.2                                                                                |

Prisma 7, `@prisma/adapter-pg` and pg-boss work together in the monorepo: `fromPrisma` takes the
adapter-backed transaction client without a cast. The `PgBoss` class is a named export.

## How to run

```
docker compose exec db psql -U postgres -c "CREATE DATABASE recon_spike2"
# .env: SPIKE_2_DATABASE_URL=postgresql://postgres:<POSTGRES_PASSWORD>@127.0.0.1:5432/recon_spike2
pnpm install
pnpm --filter @parity/spike-2 test:db
```

Without `SPIKE_2_DATABASE_URL` the database tests skip themselves; `pnpm test` still runs the
URL-parser tests. The URL must name the database `recon_spike2`: the tests drop the `pgboss` schema.

## Runs

| Where                                               | Result                                          |
| --------------------------------------------------- | ----------------------------------------------- |
| Sandbox: Node 22.24, PostgreSQL 16.16, pnpm 12.26.0 | 7 database tests and 15 parser tests pass       |
| Project stack: Compose PostgreSQL 17, Node 24       | all tests pass (run by the author, 19 Dec 2026) |

## Not covered here

One full-mode instance, one process, superuser login, no worker. Crash, retry, dead letter and
duplicates (T0b.10); send-only mode, pool sizes, privileges, the burst and process separation
(T0b.11); the outbox comparison (T0b.12).

## Docs to fold in at T0b.14

ARCHITECTURE.md section 3.7 and the verification log, BUILD_PLAN.md and docs/SETUP.md ("Spike 2")
already carry the T0b.9 results. Still to close at T0b.14: the Spike 2 text in section 9 (scenario 8
is done here).
