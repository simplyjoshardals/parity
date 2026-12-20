# Spike 2, parts 2A, 2B and 2C (T0b.9 to T0b.11): atomic enqueue, crash, retry, dead letter, duplicates, modes, pools, privileges

Question (ARCHITECTURE.md section 9, Spike 2): inside one `prisma.$transaction`, can a business row
and a pg-boss job be written so that both exist after commit and neither exists after rollback?

Scope: part 2A (T0b.9) is scenarios 1 (commit), 2 (rollback) and 8 (environment compatibility). Part 2B
(T0b.10, below) is scenarios 3 (crash), 4 (retry and dead letter) and 5 (duplicates). Scenarios 6, 7 and 9 are
T0b.11 (part 2C, below), and part B (the outbox) with the ADR is T0b.12. No task has an ADR of its own: the Spike 2
ADR is written in T0b.12, with measurements from all four tasks.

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
   (scenario 7) is not tested here; part 2C tests it, and shows pg-boss does not need `pgcrypto`.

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

## Part 2C (T0b.11): worker modes, pools, privileges

Scenarios 6, 7 and 9 pass, and the job state names and the statistics source for `/ops/jobs*` are settled. Evidence is
`test/spike-2c.db.test.ts` (23 database tests in four groups) plus the unit tests for `src/roles-env.ts`,
`src/privileges.ts`, `src/job-stats.ts`, `src/burst.ts` and `src/proc-protocol.ts` (38). It needs the three role URLs
for the groups that log in as a runtime role (see How to run). Run on PostgreSQL 16 in a sandbox; **not yet run on the
Compose PostgreSQL 17 or on Windows.**

| Scenario                      | What the tests show                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6. Transactional worker       | A Prisma write inside the handler is **not** part of the job's transaction: it commits on its own connection and stays after the job fails. A write through `tx.executeSql` is invisible from outside while the handler runs and rolls back with the job. A 1 s handler and a 30 s handler each hold one connection in an open transaction for as long as they run (29.9 s measured, 119 samples, no timeout, no error) |
| 7. Connections and privileges | The owner installs pg-boss with no `CREATE` on the database and no `pgcrypto`. Runtime roles can use the schema and create nothing. A send-only API sends jobs inside a Prisma transaction. 200 simultaneous requests: all accepted, no error event, one order and one job each, peak connections 5 (Prisma) and 1 (pg-boss)                                                                                            |
| 9. Process separation         | API and worker as two real processes, each logged in as its own role. Worker stopped: the API still answers 202 and the jobs wait in `created`. API stopped as well: a new worker drains all 15 jobs                                                                                                                                                                                                                    |

### The two things that decide the design

**Modes** (`createBossForMode` in `src/queue.ts`):

| Mode        | migrate | supervise | schedule | Run by                                                                                     |
| ----------- | ------- | --------- | -------- | ------------------------------------------------------------------------------------------ |
| `provision` | yes     | no        | no       | the owner login, once per deploy: installs pg-boss, creates the queues, applies the grants |
| `worker`    | no      | yes       | no       | the worker process, as `recon_worker_login`                                                |
| `send_only` | no      | no        | no       | the API process, as `recon_api_login`                                                      |

All three set `createSchema: false`, and the worker also sets `reindex: false`. `schedule` is off because cron needs
grants on the schedule table that no test here has used (see Not covered).

**Privileges** (`src/privileges.ts`, one list that both the provisioning code and the tests read):

1. Infrastructure, once, as a superuser: `CREATE SCHEMA pgboss AUTHORIZATION recon_owner`.
2. Migration, as `recon_owner_login` with `SET ROLE recon_owner` (the connection option `-c role=recon_owner`): install
   pg-boss, create the queues, run the grants. Every table and function ends up owned by `recon_owner`.
3. Runtime: data privileges only.

| Role           | `pgboss` tables                                   | Privileges                             |
| -------------- | ------------------------------------------------- | -------------------------------------- |
| both           | schema                                            | `USAGE`                                |
| `recon_api`    | `version`, `queue`                                | `SELECT`                               |
| `recon_api`    | `job`, `job_common`                               | `SELECT`, `INSERT`                     |
| `recon_api`    | `instance`                                        | `SELECT`, `INSERT`, `UPDATE`, `DELETE` |
| `recon_worker` | `queue`, `version`                                | `SELECT`, `UPDATE`                     |
| `recon_worker` | `job`, `job_common`, `job_dependency`, `instance` | `SELECT`, `INSERT`, `UPDATE`, `DELETE` |

A test compares the privileges that really exist on every `pgboss` table with this list, so an extra grant fails it,
and the positive tests (send, run, retry, dead-letter, supervise) fail if one is missing.

### Findings

1. **`start()` needs `CREATE` on the database unless `createSchema` is false.** By default it runs
   `CREATE SCHEMA IF NOT EXISTS`, and PostgreSQL checks the database privilege before it looks at whether the schema
   exists. The owner got `permission denied for database` with the schema already there. With the schema pre-created
   and `createSchema: false` the owner installs everything without it.
2. **`pgcrypto` is not needed.** The install ran with the extension absent (`gen_random_uuid()` is part of PostgreSQL
   since 13). The `pgcrypto` line in `prepareBusinessTable`, in `infra/postgres/init/01-roles-and-extensions.sql` and
   in migration `0001` is harmless, and its "required by pg-boss" comment is now wrong.
3. **Queue creation is an owner step.** The API is refused `createQueue` (`permission denied`). Queues are created by the
   migration, and the worker only runs `start()`, which checks the schema version.
4. **The grants were found by trial, one denial at a time, with the server log naming each missing privilege.** Two are
   not obvious: `INSERT ... RETURNING` needs `SELECT` as well, and even a send-only `start()` registers its instance and
   deletes dead ones, so the API needs `DELETE` on `instance` (or `registerInstance: false`, not chosen: the registry
   is useful to see which processes are alive).
5. **A worker with supervision on runs cleanly as a runtime role.** Success, retry and dead letter worked with the
   supervisor passing every second, and no error event. The supervisor also keeps daily statistics partitions, but
   only when `persistQueueStats` is on (the default is off); that would need the owner. This is from reading the
   source, not a test.
6. **A send-only instance still needs `start()`.** `send` throws `Database not opened` without it, with or without
   `db: fromPrisma(tx)`.
7. **Pools.** pg-boss's default pool is 10 (the `pg` default; `max ?? 10` in the source). A send that joins a Prisma
   transaction uses Prisma's connection, so the pg-boss pool barely moves during a burst (peak 1 of 2). What limits the
   burst is Prisma's pool and its `maxWait` of 2000 ms: with a pool of 1 and a 40 ms transaction, 47 requests were
   accepted and 153 refused with a clean 503 (counts vary per run), every request got an answer, and the orders and jobs
   still matched one to one. A request that holds a Prisma transaction open while it waits for a second pooled connection
   would deadlock a small pool; this route does not, and nothing here tests it.
8. **Statistics source for `/ops/jobs/summary`: SQL grouped by state on `pgboss.job`.** It is exact at once (a job sent
   a moment ago is counted), and the API role can run it with the `SELECT` it already has. `boss.getQueueStats()` serves
   a cache and, when the cache is stale, re-counts the whole job table **and writes the result**, so the API role gets
   `permission denied` only when the cache happens to be stale. That intermittent failure, and a full count on the
   request path, rule it out. In one run the exact `created` count was 3 while the cached counts on the queue row still
   said 2.
9. **Job states:** `created`, `retry`, `active`, `completed`, `cancelled`, `failed`. The code's list (`src/job-stats.ts`)
   is checked at compile time against pg-boss's own type and at test time against the database enum, and an unknown state
   in a count is reported as an error. **Dead letter is not a state**: a dead-lettered job is a `created` copy in the
   dead-letter queue (2B, finding 4), so `/ops/jobs?state=` has to filter on a queue and a state together.
10. **Process separation works through the database alone.** The two child processes share no memory. Each process's
    connections show the right login in `pg_stat_activity` (`recon_api_login`, `recon_worker_login`), and none of the
    three processes reported an error event.

### Left open, on purpose

- **The supervisor interval and `expireInSeconds`** (2B, finding 5) are still not chosen. The test processes use 5 s
  only to keep the tests short. Decide them with the real worker, from how long a job may legitimately run.
- **Cron** (`schedule`), **reindex as a non-owner** and **queues with their own table** (`partition: true`) were not
  exercised. Each is likely to need more grants (the schedule table, ownership, new tables). Add a test with each feature.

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
# for part 2C, also (the passwords are RECON_OWNER_PASSWORD, RECON_API_PASSWORD and RECON_WORKER_PASSWORD):
# SPIKE_2_OWNER_DATABASE_URL=postgresql://recon_owner_login:<pw>@127.0.0.1:5432/recon_spike2
# SPIKE_2_API_DATABASE_URL=postgresql://recon_api_login:<pw>@127.0.0.1:5432/recon_spike2
# SPIKE_2_WORKER_DATABASE_URL=postgresql://recon_worker_login:<pw>@127.0.0.1:5432/recon_spike2
pnpm install
pnpm --filter @parity/spike-2 test:db
```

Without `SPIKE_2_DATABASE_URL` the database tests skip themselves; `pnpm test` still runs the 126 unit
tests. Without the three role URLs only the 2C transactional-worker group runs; the other 2C groups skip. The URL must name the database `recon_spike2`: the tests drop the `pgboss` schema and the spike
tables. Part 2B starts a child process, so it needs `tsx` (a devDependency of this package, installed by
`pnpm install`). `SIGKILL` works on Windows as well as Linux, unlike `SIGTERM`, so these tests are not skipped there (confirmed on the author's Windows machine).
The 2B tests take 20 to 25 seconds in total (real expiry and backoff waits). The 2C tests take about a minute, half of
it the 30-second handler. Part 2C also starts two child processes and stops them with a `stop` line on stdin, which works
on Windows, unlike a `SIGTERM`.

## Runs

| Where                                               | Result                                                                                                                                                                                                     |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sandbox: Node 22.24, PostgreSQL 16.16, pnpm 12.26.0 | 2A: 7 database tests and 15 parser tests pass                                                                                                                                                              |
| Project stack: Compose PostgreSQL 17, Node 24       | 2A: all tests pass (run by the author, 19 Dec 2026)                                                                                                                                                        |
| Sandbox: Node 22.24, PostgreSQL 16 (apt), npm       | 2B: 88 unit and 22 database tests (7 from 2A, 15 from 2B) pass; the database file passed in 3 runs in a row. Packages were installed with npm at the pinned versions, because pnpm was not available there |
| Author's machine: Windows, project stack            | 2B: 88 unit and 22 database tests pass (19 Dec 2026). `SIGKILL` works on Windows. Crash recovery 1992 ms, backoff gaps 2.05 s and 4.05 s                                                                   |
| Sandbox: Node 24.24, PostgreSQL 16.16, pnpm 12.26.0 | 2C: 126 unit and 45 database tests pass together (171), typecheck clean. Burst of 200: all accepted in about 1 s, peaks 5 and 1 connections. 30 s handler: transaction open 29.9 s                         |
| Project stack: Compose PostgreSQL 17, Node 24       | 2C: **not yet run.** Run it and add the result here (the transactional-worker timeout uses `transaction_timeout`, new in 17)                                                                               |

## Not covered here

Parts 2A and 2B use one full-mode instance and the superuser login. Part 2C adds the modes and the runtime roles. Not
covered anywhere: crash recovery at the default 60 s supervisor, `heartbeatSeconds`, cron under the worker role,
`REINDEX` as a non-owner, queues with their own table, `persistQueueStats`, a request holding a Prisma transaction while
it waits for a second connection, the real webhook route and its cost (T8.3), and PostgreSQL 17 and Windows for 2C. The
outbox comparison is T0b.12.

## Docs to fold in at T0b.14

ARCHITECTURE.md section 3.7 and the verification log, BACKEND_CONTRACT.md (section 3.7 and the open items),
BUILD_PLAN.md and docs/SETUP.md ("Spike 2") already carry the T0b.9 to T0b.11 results. Still to close at T0b.14: the
Spike 2 text in section 9 (scenarios 1 to 9 are done here, part B is T0b.12), and the wrong "required by pg-boss" comment
on `pgcrypto` in `infra/postgres/init/01-roles-and-extensions.sql`. Migration `0001` carries the same comment: it is
already applied, so leave it.
