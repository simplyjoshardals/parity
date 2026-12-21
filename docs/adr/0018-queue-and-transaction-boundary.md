# ADR 0018: Queue and transaction boundary: pg-boss with transactional enqueue

Status: **Accepted**, 21 Dec 2026 (task T0b.12). The rule below was written before any outbox code existed. Measurements from the
owner's machine (Windows, PostgreSQL 17.12 in Docker Compose, Node 26.14.0, four runs) and from a sandbox (PostgreSQL 16, three runs)
were judged against it unchanged. They give the same verdict. Evidence: `spikes/spike-2-queue/RESULT.md` (parts 2A to 2D) and its
161 unit and 71 database tests.

## Context

ARCHITECTURE.md section 3.7 chose pg-boss because it keeps jobs in the same PostgreSQL database, so a job can be written in the same
transaction as the business row. Section 9 made that conditional on Spike 2 and named the fallback: an outbox table written in the
business transaction, with a relay. T0b.9 to T0b.11 tested the pg-boss path: atomic enqueue, crash, retry, dead letter, duplicates,
modes, pools, privileges and process separation. T0b.12 built the other path and ran it through the same scenarios, so the choice
rests on a comparison instead of on the absence of a failure.

"Outbox" means two things, and both were built:

- **Outbox that runs the work itself** (`src/outbox*.ts`). A job is a row in `spike_outbox`, inserted in the business transaction.
  A short `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED)` claims rows and sets a lease, the handler runs outside any
  transaction, and a guarded `UPDATE` completes or fails the row. Expired leases, retry, backoff, dead letter and requeue are ours.
  This is what section 3.7 means by "reimplements retries, backoff, dead-lettering".
- **Outbox plus pg-boss relay** (`src/outbox-deliver-boss.ts`). The same table and claim, but the relay's handler calls `boss.send`
  and pg-boss does the rest. This is the documented fallback.

## Decision rule (fixed before the run)

The plan's rule had conditions 1 and 2. Condition 3 and the two estimates were added before any outbox code was written, after
reading the build plan: T9.3 needs "a pg-boss schedule per provider", which Spike 2 never exercised, so an outbox would have to grow a
scheduler the spike did not build. None of it was changed after a number was known.

Choose the outbox that runs the work itself over pg-boss with transactional enqueue only if **all** of these hold:

1. It passes scenarios 2 to 4 of the Spike 2 plan (atomic enqueue, crash, retry, backoff, dead letter, requeue), including a crash on
   the last allowed attempt and claims that never hand one row to two workers, and the relay's crash window is absorbed.
2. Its owned code, plus 100 estimated lines for what the plan needs and the spike did not build (80 for a scheduler, 20 for
   retention of finished rows), is at most 1.5 times the pg-boss path's owned code, counted the same way. `src/loc-manifest.ts` lists
   the declarations on each side, and `pnpm --filter @parity/spike-2 loc` reproduces the count. The pg-boss library itself is not
   counted, which favours pg-boss.
3. Its enqueue transaction p95 and its drain throughput are not worse than pg-boss's by more than 25 percent.

Otherwise pg-boss stays. "Outbox plus pg-boss relay" is chosen only if a pg-boss scenario fails. None did.

## Numbers

**The owner's runs** (Windows, PostgreSQL 17.12 in Docker Compose, Node 26.14.0. Run 1 is the full `test:db`, runs 2 to 4 are
`test:db -t measurement`. Each cell is a run, in order. The crash and backoff rows come from run 1 only, because the measurement
filter does not run those tests):

| Measure                                     | pg-boss                 | Outbox                      |
| ------------------------------------------- | ----------------------- | --------------------------- |
| Owned code, lines (declaration count)       | 304                     | 472 (+17 relay)             |
| Enqueue transaction p50, ms (n=300)         | 10.0, 11.3, 10.6, 14.5  | 8.5, 9.6, 9.2, 12.5         |
| Enqueue transaction p95, ms                 | 14.6, 14.8, 14.1, 39.0  | 12.2, 13.7, 12.0, 36.8      |
| Commit to effect p50, ms (n=24, 0.5 s poll) | 232, 183, 222, 210      | 241, 282, 303, 258          |
| Commit to effect p95, ms                    | 482, 493, 494, 446      | 413, 507, 521, 494          |
| Drain 1,000 jobs, 1 worker, jobs/s          | 191, 122, 147, 148      | 92, 115, 124, 98            |
| Drain 1,000 jobs, 4 workers, jobs/s         | 602, 695, 480, 691      | 338, 333, 231, 403          |
| SIGKILL to the job running again, ms        | 2205 (to `retry` state) | 2093 (to the retry's claim) |
| Backoff gaps, windows [1, 2] and [2, 4], s  | 2.05, 3.06              | 1.57, 3.60                  |

**The sandbox** (PostgreSQL 16.16, Node 22.24, three runs, each cell a run):

| Measure                                     | pg-boss                 | Outbox                      |
| ------------------------------------------- | ----------------------- | --------------------------- |
| Enqueue transaction p50, ms (n=300)         | 2.8, 2.7, 2.5           | 2.1, 1.9, 1.8               |
| Enqueue transaction p95, ms                 | 6.4, 6.2, 6.3           | 6.0, 4.3, 4.1               |
| Commit to effect p50, ms (n=24, 0.5 s poll) | 243, 237, 309           | 187, 276, 168               |
| Commit to effect p95, ms                    | 483, 482, 467           | 479, 506, 370               |
| Drain 1,000 jobs, 1 worker, jobs/s          | 1032, 1012, 1161        | 763, 825, 809               |
| Drain 1,000 jobs, 4 workers, jobs/s         | 1330, 1098, 1425        | 901, 928, 938               |
| SIGKILL to the job running again, ms        | 2871 (to `retry` state) | 2029 (to the retry's claim) |
| Backoff gaps, windows [1, 2] and [2, 4], s  | 1.50, 4.00              | 1.51, 2.52                  |

Drain used batches of 10, a 0.5 s poll and an immediate re-poll after a full batch on both sides. Latency is bound by the poll
interval on both sides (p95 about 0.5 s). On the owner's machine the outbox's p50 was 48 to 99 ms higher in three of four runs (and
p95 3 to 11 percent higher in those three); it was equal in the first run and in the sandbox. I have no tested explanation, it is
small beside the poll interval, and it is not part of the rule. The crash figures end at different points (pg-boss's at the job
being back in `retry`, before a worker claims it; the outbox's at the retry's claim), so they are not a ranking. Both used a 2 s
expiry or lease. Absolute figures are several times lower on the owner's machine (enqueue 10 to 14 ms against 2.7 ms, 1-worker drain 122 to 191
against about 1,000 jobs/s), which is a property of that machine, not of either path. Run 4 had a noisy enqueue tail on both
paths (p95 about 37 to 39 ms).

## Applying the rule

1. **Met.** All 26 outbox database tests pass: commit, rollback, duplicate, visibility, SIGKILL after a partial write, SIGKILL after
   the effect, SIGKILL on the last allowed attempt, a lease lost to a newer attempt, 200 rows over four concurrent claimers (each row
   once), a locked row skipped and not waited for, retry with backoff, dead letter, requeue and its refusals, five simultaneous requeues
   (one wins), and the relay's crash window (one pg-boss job with a dedupe key, two jobs without, and one effect either way). Four
   deliberate breakages of the code each failed the matching test.
2. **Not met.** 472 against 304 lines is 1.55 measured and 1.88 with the estimates. Measured alone it is over the line but
   within counting noise (the `OutboxEvent` type, which exists for the tests, is 12 lines). The rule counts the estimates, and they
   are estimates: without them this condition would be a near miss. Condition 3 and decision 3 below do not depend on them.
3. **Not met.** Enqueue is better on the outbox in every run (owner's p50 13 to 15 percent lower and p95 6 to 16 percent lower;
   sandbox p50 25 to 30 percent lower). Drain is worse in every one of the 14 pairs of runs. At 4 workers it is 42 to 52 percent lower on
   the owner's machine (median 48) and 15 to 34 percent lower in the sandbox (median 30), over the 25 percent limit in 6 of 7 runs. At
   1 worker it varies widely: 6 to 52 percent lower on the owner's machine (median 28, over the limit in 2 of 4 runs) and 18 to 30
   percent in the sandbox (median 22). The 4-worker gap is the consistent one.

pg-boss with transactional enqueue stays. **Chosen: pg-boss 12.40.1 with transactional enqueue, 21 Dec 2026.**

## Decisions

1. **Enqueue with `boss.send(queue, data, { db: fromPrisma(tx) })` inside `prisma.$transaction`, as ARCHITECTURE.md 3.7 says.**
   Handlers stay ordinary workers that do their work in a short transaction guarded by an idempotency key. Nothing in sections 3.7
   or 9 changes except that the comparison is no longer open.
2. **The outbox plus pg-boss relay is the fallback, and it is built and tested.** The relay handler is 17 lines on top of the outbox.
   Switch to it if a pg-boss upgrade stops `fromPrisma` joining the transaction, or the transactional enqueue loses or orphans a job
   in production. It adds one failure window the pg-boss path does not have: a relay that dies after `send` and before marking the row
   done sends again when its lease runs out. The two defences are tested: the handler is idempotent (that is the guarantee), and a
   `singletonKey` equal to the outbox row id makes the second send return `null`, which the relay reads as "already handed over".
   The dedupe is a time slot (2B, finding 1), so it is best effort.
3. **The outbox that runs the work itself is not adopted.** It costs about 55 percent more code than the pg-boss path before the
   scheduler and retention the plan needs, and drained slower in every pair of runs (42 to 52 percent slower at 4 workers on the owner's machine). Building it also turned up a failure that pg-boss
   already handles: a worker that crashes on its last allowed attempt would be claimed again without end unless the expiry step
   dead-letters it (`reapExpired`, tested).
4. **What the outbox does better is recorded, because it is why the question was worth asking.**
   - The enqueue transaction is 13 to 30 percent faster at p50 (13 to 15 percent on the owner's machine, 25 to 30 in the sandbox; one
     INSERT, no second system to join).
   - Requeue of a dead row is one guarded `UPDATE` (42 lines with its types) instead of a send plus a cancel in one transaction (58
     lines with its types), and there is no dead-letter copy to keep in step.
   - There is no `null` send to interpret, no dedupe time slot on the main path, and no stack trace in a dead-letter copy (the
     outbox keeps only a cut message).
   - `/ops/jobs` counts would be plain SQL on our own table. There is no `pgboss` schema, no owner-run install and no second pool.
     Reasoned, not tested: the API role would need INSERT on the table and the worker SELECT and UPDATE, and nothing on a library schema.
   - No dependency on a single maintainer (section 3.7, trade-offs).
     Revisit if the single-maintainer risk materialises, or T9.3's `schedule` or the ops dashboard prove hard on pg-boss.
5. **What the outbox would leave to us** (each was built, or estimated, or is listed under "Not in T0b.12"): lease and expiry
   handling, retry delay and backoff, dead letter, requeue with an audit, a guard so a worker that lost its lease cannot overwrite a
   newer attempt, retention of finished rows, scheduling, queue statistics, and any priority or singleton rule. pg-boss ships all of
   them.
6. **The spike's outbox code stays as evidence and is never imported by an app.** If it were ever adopted, its raw SQL would live in
   `packages/db` (ARCHITECTURE.md section 3.2).

## Not in T0b.12

- More runs. The owner's machine has four and the sandbox three. The 1-worker drain ratio moved a lot between runs (6 to 52 percent
  lower on the owner's machine) and the 4-worker ratio much less (42 to 52 percent).
- A scheduler and retention. They are estimates in the rule, not code.
- Batch completion. The outbox completes row by row, which is the likely reason it drains slower: it runs about two statements per
  job (the handler's write and the completion) against about one for pg-boss, which completes a batch at once. The 4-worker ratio is
  about one to two in all four of the owner's runs (0.48 to 0.58), which fits. The 1-worker ratio varied too much (0.48 to 0.94) to
  support it. It was not tested, and a batched `UPDATE` would narrow the gap at the price of more code. It was not built, so the rule
  judged the code as written.
- `LISTEN` and `NOTIFY` wake-ups. pg-boss has an opt-in `notify`, and an outbox could `pg_notify` inside the transaction. Both were
  measured poll-only.
- Table bloat and vacuum under claim-and-complete churn (each outbox row is written three times). Not measured on either side.
- The outbox's runtime-role privileges (reasoned only) and scenario 5 (duplicate enqueue) on the outbox.
- A difference from pg-boss: an expired lease is runnable at once, without the retry delay.
- ARCHITECTURE.md section 9 and the "What the spikes change" table, the verification log, and one stale DATA_MODEL.md open-items
  row: left for T0b.14 (`RESULT.md` lists them).
