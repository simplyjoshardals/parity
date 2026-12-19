# Spike 2, parts 2A and 2B (T0b.9, T0b.10): atomic enqueue, crash, retry, dead letter, duplicates

Question (ARCHITECTURE.md section 9, Spike 2): inside one `prisma.$transaction`, can a business row
and a pg-boss job be written so that both exist after commit and neither exists after rollback?

Scope: part 2A (T0b.9) is scenarios 1 (commit), 2 (rollback) and 8 (environment compatibility). Part 2B
(T0b.10, below) is scenarios 3 (crash), 4 (retry and dead letter) and 5 (duplicates). Scenarios 6, 7 and 9 are
T0b.11, and part B (the outbox) with the ADR is T0b.12. Neither task has an ADR of its own: the Spike 2 ADR is
written in T0b.12, with measurements from all four tasks.

## Part 2A (T0b.9): atomic enqueue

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
   without one. A `null` was not provoked in 2A. T0b.10 provoked it with a dedupe option: pg-boss returns
   `null` when it refuses a duplicate, and the helper now reports that as `duplicate_job` (see part 2B).
4. Errors from inside the transaction are told apart by type, not by message: `duplicate_ref`,
   `enqueue_failed`, `no_job_created`, `transaction_failed` (`src/enqueue.ts`).
5. A fresh `boss.start()` on an empty schema installed pg-boss schema version 48. The spike database
   login is the superuser and `pgcrypto` is created by the test setup. The runtime-role privilege plan
   (scenario 7) is not tested here.

## Part 2B (T0b.10): crash, retry, dead letter, duplicates

Scenarios 3, 4 and 5 pass: **no lost job, no duplicated effect.** Evidence is the second `describe` of
`test/spike-2.db.test.ts` (15 database tests; one file for both parts, because every run drops the `pgboss`
schema), plus 73 new unit tests of the pure code. Same method as 2A: counts by plain SQL on `pgboss.job`, `spike_effect`
and `spike_partial`. The crash is a real child process (`src/crash-worker.ts`, started with `node --import tsx`) that
receives a real `SIGKILL`.

The handler (`src/handlers.ts`) follows the design of ARCHITECTURE.md 3.7: an ordinary worker, one atomic
`INSERT ... ON CONFLICT DO NOTHING` keyed by the business reference (`order:<ref>`, not the job id), and pg-boss marks
the job complete afterwards.

| Scenario | Test                           | What it proves                                                                                                                                                                                                                       |
| -------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 3        | crash after a partial write    | The child commits a row, is killed (exit signal `SIGKILL`), and nobody calls `fail()`. The job stays `active`, then returns to `retry` 2.0 to 3.0 s later. A healthy worker completes it with `retryCount` 1. One effect, one job.   |
| 3        | crash after the effect         | The child applies the effect and is killed before the job is completed. The retry runs, finds the effect already there (`applied` is false) and skips it. **This is the test where the idempotency key matters** (mutation 1 below). |
| 4        | handler always throws          | `retryLimit` 2 gives 3 attempts. Gaps were 1.5 to 2.05 s, then 2.5 to 4.05 s, inside the documented windows [1, 2] and [2, 4] plus up to 0.5 s of polling. The original ends `failed` with `retryCount` 2.                           |
| 4        | dead-letter arrival            | Exactly one copy in the dead-letter queue, state `created`, with `sourceName`, `sourceId`, `sourceRetryCount` 2 and `sourceOutput` (the error). No effect was applied.                                                               |
| 4        | throws twice, then succeeds    | Completed with `retryCount` 2. Nothing in the dead-letter queue. One effect.                                                                                                                                                         |
| 4        | manual requeue                 | `requeueDeadLetter` sends a new job and cancels the dead-letter copy in one transaction. The new job completes, one effect. A second requeue of the same copy is refused (`wrong_state`).                                            |
| 4        | concurrent requeue             | Two requeues at the same moment: exactly one wins, and the source queue gets one new job, never two.                                                                                                                                 |
| 4        | requeue refusals               | `invalid_id`, `not_found`, `wrong_source`, `not_dead_letter`. None of them changes anything.                                                                                                                                         |
| 4        | negative control               | `boss.retry()` on the failed original puts it back in play but leaves the dead-letter copy `created`: two live jobs for one event. If both run, the idempotency key keeps the effect single.                                         |
| 5        | dedupe key plus window         | Same key twice inside the window: one job, one row. The second call returns `duplicate_job` and its row is rolled back.                                                                                                              |
| 5        | finding: key without window    | On a standard queue a `singletonKey` alone does not dedupe: both sends returned a job id.                                                                                                                                            |
| 5        | policy `short`                 | The key dedupes only while the first job is still waiting. Once it is `active`, the same key is accepted again.                                                                                                                      |
| 5        | no dedupe at all               | Two jobs for one event both run. One applies the effect, the other is a no-op.                                                                                                                                                       |
| 5        | fails after the effect         | A handler that throws after writing the effect is retried and does not write it again.                                                                                                                                               |
| 5        | malformed dedupe, error events | An empty key is refused before anything is written. pg-boss emitted no `error` event.                                                                                                                                                |

Mutation checks (done by hand, not kept in the suite). With the idempotency key made unique per call, four tests fail,
including crash after the effect. The first version of the crash test passed this mutation, because a worker killed
after a partial write never applied the effect; the second crash point was added for that reason. Without passing the
dedupe window to pg-boss, the dedupe test fails. Without cancelling the dead-letter copy, the requeue and concurrent
requeue tests fail.

### Findings

1. **A `singletonKey` alone does not dedupe on a standard queue.** Dedupe needs `singletonSeconds` or a queue policy
   (`short`, `stately`, `exclusive` also refused a second job with the same key while one was waiting). The helper takes
   `dedupe: { key, windowSeconds }`.
2. **The window is a fixed time slot, not a sliding one.** A job sent at 11:55 with `singletonSeconds: 3600` got
   `singleton_on` 11:00, so two sends on either side of a slot boundary both succeed. Queue dedupe is best effort. The
   guarantees are the unique business key (2A) and the idempotent handler.
3. **`null` from `send` is how pg-boss refuses a duplicate, and it does not say why.** The helper infers the reason from
   the dedupe option: `duplicate_job` when a dedupe was asked for, `no_job_created` otherwise. In both cases the business
   row is rolled back, so a row never exists without its job. For a replayed event that is the right outcome ("already
   handled"). A different use, many writes sharing one pending job, would want the row committed and the job skipped. That
   is not built; decide it when a task needs it.
4. **`boss.retry()` on a failed job is not a safe manual requeue when a dead-letter queue is set.** The dead-letter copy
   stays `created`, so the event has two live jobs. `src/requeue.ts` requeues from the copy instead (send plus cancel in
   one `fromPrisma(tx)` transaction). The audited retry on `/ops/jobs` (T11) should use that pattern.
5. **Crash recovery time is expiry plus the supervisor.** A killed worker's job stays `active` until `expireInSeconds`
   passes and the supervisor runs. With `expireInSeconds` 2 and a 1 s supervisor it took 2.0 to 3.0 s across the runs (Linux sandbox and Windows). The supervisor
   interval defaults to 60 s (read in `pg-boss/dist/attorney.js`); recovery at the default was not measured. The tests
   run the supervisor every second for speed. Both settings are for T0b.11 to fix, because the worker owns supervision.
   `heartbeatSeconds` (minimum 10) is another way to detect a dead worker. It was not tested.
6. **`retryLimit` counts retries, not attempts.** `retryLimit` 2 gives 3 attempts, and `retryCount` is 0 on the first.
7. **The documented backoff formula matches what happened.** `src/backoff.ts` turns it into a window, and real gaps fell
   inside it. Polling adds up to the worker's poll interval on top.
8. **A dead-letter copy carries the failure's full error, stack trace included** (`sourceOutput`). The `/ops/jobs` page
   must not show it raw to every role.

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

Without `SPIKE_2_DATABASE_URL` the database tests skip themselves; `pnpm test` still runs the 88 unit
tests. The URL must name the database `recon_spike2`: the tests drop the `pgboss` schema and the spike
tables. Part 2B starts a child process, so it needs `tsx` (a devDependency of this package, installed by
`pnpm install`). `SIGKILL` works on Windows as well as Linux, unlike `SIGTERM`, so these tests are not skipped there (confirmed on the author's Windows machine).
The 2B tests take 20 to 25 seconds in total (real expiry and backoff waits).

## Runs

| Where                                               | Result                                                                                                                                                                                                     |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sandbox: Node 22.24, PostgreSQL 16.16, pnpm 12.26.0 | 2A: 7 database tests and 15 parser tests pass                                                                                                                                                              |
| Project stack: Compose PostgreSQL 17, Node 24       | 2A: all tests pass (run by the author, 19 Dec 2026)                                                                                                                                                        |
| Sandbox: Node 22.24, PostgreSQL 16 (apt), npm       | 2B: 88 unit and 22 database tests (7 from 2A, 15 from 2B) pass; the database file passed in 3 runs in a row. Packages were installed with npm at the pinned versions, because pnpm was not available there |
| Author's machine: Windows, project stack            | 2B: 88 unit and 22 database tests pass (19 Dec 2026). `SIGKILL` works on Windows. Crash recovery 1992 ms, backoff gaps 2.05 s and 4.05 s                                                                   |

## Not covered here

Still one full-mode pg-boss instance per process, superuser login, and the child process in 2B is a full
instance too (not send-only). Not covered: a transactional worker, send-only mode, who creates the queues, pool sizes,
privileges, the 200-request burst and process separation (T0b.11); the outbox comparison (T0b.12). Also not covered:
crash recovery at the default 60 s supervisor, and `heartbeatSeconds`.

## Docs to fold in at T0b.14

ARCHITECTURE.md section 3.7 and the verification log, BUILD_PLAN.md and docs/SETUP.md ("Spike 2")
already carry the T0b.9 and T0b.10 results. Still to close at T0b.14: the Spike 2 text in section 9
(scenarios 1 to 5 and 8 are done here).
