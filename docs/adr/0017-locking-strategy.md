# ADR 0017: Locking strategy for matching

Status: **Accepted**, 18 Dec 2026 (task T0b.8). The rule below was written before any number existed and the owner's run of the
matrix in `spikes/spike-1-concurrency/RESULT.md` (PostgreSQL 17, Node 24) was judged against it unchanged.

## Context

The project exists to stop one record being in two active matches of the same leg. ARCHITECTURE.md section 3.8 recommends, in layers:
`SELECT ... FOR UPDATE` in ascending id order, a re-check after locking, and the partial unique index on
`(source_record_id, leg) WHERE is_active` as a safety net. Section 9 made that conditional on Spike 1. T0b.7 built the harness and
strategy 1. T0b.8 built the other four strategies, ran them through the same harness and audit, and tested the Prisma behaviour the
write path depends on. Evidence: `spikes/spike-1-concurrency/RESULT.md` and its 62 database tests.

No document gives a target rate, although the pass criteria ask for a strategy that "sustains the target rate without retry storms".
The rule below stood in for it.

## Decision rule (fixed before the run)

A strategy is adoptable only if, in the owner's matrix (10,000 attempts at 2, 4, 8 and 16 workers, pool 1,000, seed 1):

1. no record is ever in two active matches, with the index on **and** with it dropped (so the strategy, not the index, does the work);
2. no attempt ends in an error after 5 retries;
3. at 16 workers, retries per ok attempt are at most 0.1;
4. at 16 workers, throughput is at least half of strategy 1's on the same machine (read per pair of runs: index on, index off, hot spot).

If several strategies are adoptable, choose strategy 1, unless strategy 5's throughput at 16 workers beats it by more than 25 percent
in both the matrix and the hot-spot run. A strategy that needs a new convention in every code path (a lock only code that takes it
honours) has to earn it.

## Numbers (the owner's run, 16 workers, one run per cell)

| Strategy             | Attempts/s (on / off / hot spot) | Retries/ok (on / off / hot) | p95 ms (index on) | p99 ms (index on) | Failed after 5 retries (on / off)      | Double matches, index off   |
| -------------------- | -------------------------------- | --------------------------- | ----------------- | ----------------- | -------------------------------------- | --------------------------- |
| 1 for-update-ordered | 632 / 422 / 461                  | 0.000 / 0.000 / 0.000       | 39.9              | 73.4              | 0 / 0                                  | 0                           |
| 2 optimistic-version | 490 / 204 / 402                  | 0.016 / 0.016 / 0.058       | 55.1              | 81.7              | 0 / 0                                  | 0                           |
| 3 serializable-retry | 75 / 153 / not run               | 0.919 / 1.382 / not run     | 756.5             | 1,180.2           | 506 / 1,192                            | 0                           |
| 4 index-only         | 180 / 341 / not run              | 0 / 0 / not run             | 166.5             | 293.2             | 5,470 unique violations (expected) / 0 | about 7,100 doubled records |
| 5 advisory-lock      | 304 / 262 / 265                  | 0.000 / 0.000 / 0.000       | 83.6              | 186.5             | 0 / 0                                  | 0                           |

Strategy 3 with 20 retries and the index on: 149 attempts/s, 0.589 retries per ok attempt, p95 264.7 ms, p99 1,049.6 ms, no failures.

Applying the rule: strategies 1, 2 and 5 pass rules 1 to 3; strategy 3 fails rules 2, 3 and 4 and strategy 4 fails rule 1. On rule 4,
strategy 2 is at 78%, 48% and 87% of strategy 1's throughput and strategy 5 at 48%, 62% and 57%, each missing by a few points in one
pair. Strategies 1, 2 and 5 are therefore adoptable (2 and 5 with one near-miss each), and the tie-break applies: strategy 5 is slower than strategy 1 in every pair,
so it does not beat it by 25 percent. **Chosen strategy: 1 (for-update-ordered), 18 Dec 2026.**

## Decisions

1. **Adopt strategy 1 for the matching write path, with the layers of section 3.8:** `SELECT id, amount_minor FROM source_record WHERE
id = ANY($1) ORDER BY id FOR UPDATE` (one statement, locks taken in id order), a check that every record came back (a missing row
   would otherwise lock fewer records than asked), the re-check inside the lock, then the inserts. READ COMMITTED, so the re-check
   after a wait takes a fresh snapshot. In the matrix it had no retry, no deadlock and no failure in any of its 10 table rows, and the
   highest throughput of the five at 16 workers in all three pairs.
2. **The partial unique index stays as the net, in every environment.** Strategy 4 shows what it does alone: it stops the double match
   (20 concurrent writers, exactly one match), and with it dropped, no check and no lock lets every attempt through. It is also costly
   as the only answer, because every loser, including every attempt on an already-matched record, ends as a rolled-back transaction:
   5,470 of 10,000 attempts at 16 workers, 180 attempts/s against 632. Production code looks first (the re-check) and lets the index
   catch what the check cannot.
3. **Not strategy 2 (optimistic version).** Its numbers pass the rule, but it needs a mutable `version` column on `source_record`, whose
   only mutable columns are the voiding ones (the real version column is on `match`), and the version moves when any leg matches the
   record. Its UPDATE also holds row locks until commit in an order nothing sorts; none of its roughly 100,000 attempts deadlocked, but
   nothing guarantees that. It would add what strategy 1 has (row locks) and subtract its ordering.
4. **Not strategy 3 (SERIALIZABLE with retry).** It is correct even without the index, but its price is retries and tail latency that
   grow with the number of workers: at 16 workers 0.919 retries per ok attempt, 506 of 10,000 attempts out of retries and p99 1.18 s;
   with 20 retries it passes at 0.589 retries per ok attempt, 149 attempts/s and p99 1.05 s. It stays the documented alternative if
   strategy 1 meets a case the locking cannot cover.
5. **Strategy 5 (advisory locks) is the named fallback, not the default.** It is correct and quiet: no retry, no failure and no deadlock
   in any run, and it writes no WAL for the lock (50 `FOR UPDATE` locks wrote about 2.8 KB, 50 advisory locks none). But it ran at
   48% to 62% of strategy 1's throughput and p99 187 ms against 73 ms at 16 workers (likely the one statement per lock), it protects
   only code that takes the lock (a new write path that forgets it is unprotected), and `FOR UPDATE` on the record rows is the same
   statement that finds missing records. Choose it only if row-lock WAL or bloat on `source_record` turns out to hurt in production.
6. **Every matching transaction sets `lock_timeout` below Prisma's transaction timeout.** Prisma's `timeout` does not interrupt a
   statement that is waiting for a lock: the error arrives only after the lock is freed. `SET LOCAL lock_timeout` does bound the wait
   and fails with Postgres code `55P03`. The value is T4b.2's to choose.
7. **The error classifier must read both shapes of a serialization failure, and `55P03`.** A 40001 raised at commit is a bare
   `DriverAdapterError` with its code on `cause.originalCode`, not a `PrismaClientKnownRequestError` (the spike's `signalsOf` now reads
   it, with tests). `55P03` has no kind yet. The real code gets both when it adds retry (T4b.2), even with strategy 1, because the
   fallback and the `lock_timeout` rule need them.
8. **A Prisma `create` that resolves `null` is a failure.** One strategy-3 attempt in the matrix hit `Cannot read properties of null
(reading 'id')` after `tx.spike_match.create(...)` returned `null`. The TypeError rolled it back. Real code must check for it
   instead of relying on a TypeError, and must not count every `transaction_timeout` as a locking problem (one occurred with no lock
   wait expected).
9. **Raw SQL stays inside `packages/db`,** as ARCHITECTURE.md section 3.2 says: `FOR UPDATE`, `ANY($1::uuid[])`, `SKIP LOCKED` claims
   (tested through `$queryRaw` on the transaction client), and any advisory-lock call. Two Prisma limits to remember: a `void` result
   cannot be read (`SELECT 1 AS x FROM pg_sleep(...)` and `SELECT count(*)::int FROM (SELECT pg_advisory_xact_lock(...)) AS l` both work),
   and a transaction past its `timeout` is rolled back whole (P2028).

## Not in T0b.8

- The retry parameters of the real code (the spike uses 5 ms doubling with jitter and 5 retries).
- The value of `lock_timeout`.
- Reversal, voiding and the `match` row's own lock: T4b.5 tests them on the real code.
- WAL volume or bloat over time. One statement was measured, not a workload.
- Repeats of the matrix. Each cell is one run; the gaps that decided the choice are large, the near-misses on rule 4 are noise-sized.
- ARCHITECTURE.md section 9 and the "What the spikes change" table, and SETUP.md and DATA_MODEL.md: left for T0b.14 (`RESULT.md` lists them).