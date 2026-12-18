# Spike 1: Concurrency control with Prisma and raw SQL

Spike definition: `docs/ARCHITECTURE.md` section 9, "Spike 1". Decision: `docs/adr/0017-locking-strategy.md` (accepted).
Spike code is evidence. It is never imported by an app (`docs/BUILD_PLAN.md`, section 10).

| Part | Task  | What                               | Status                                                                                               |
| ---- | ----- | ---------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1A   | T0b.7 | Harness and strategy 1             | Built and ticked in BUILD_PLAN. Its 10,000-attempt numbers are run 1 below                           |
| 1B   | T0b.8 | Strategies 2 to 5, measure, decide | **Passed (18 Dec 2026).** Strategy 1 chosen; the other four measured and ranked (section "Decision") |

## Versions in use (1B)

From the `catalog:` block of `pnpm-workspace.yaml`, all exact: `prisma`, `@prisma/client` and `@prisma/adapter-pg` 7.10.1, `zod` 4.6.7,
`tsx` 4.23.15, `vitest` 5.1.2, `typescript` 6.0.3, `@types/node` 24.19.4. 1B adds no dependency.

**The numbers below are the owner's run: PostgreSQL 17 (Compose), Node 24, `pnpm` setup checks, `test:db` and the unit tests all
green.** The author's earlier check of the code ran on PostgreSQL 16.16 and Node 22.23.5 with one shared CPU; it agreed with the
owner's run on every ordering and on most retry ratios (strategy 2: 0.009 retries per ok attempt at 8 workers in both; strategy 3:
0.52 against 0.44 with the index on, 1.12 against 0.91 with it off), and its throughput figures were meaningless and are not used.
Each cell below is **one run**, with no repeat: differences of a few percent are noise (strategy 2 at 2 workers did 63 attempts/s with
the index on and 141 with it off, which is the machine, not the index).

## 1B. Strategies 2 to 5 (T0b.8)

**Question.** Which way of stopping two matches from taking the same record is the best one to build the matching write path on, using
Prisma 7 with raw SQL where needed, and is the unique index really only a safety net?

**Result.** Strategy 1 (ordered `FOR UPDATE`, re-check, the index as the net) is the choice. It was the fastest strategy at 16 workers in
every comparison (632, 422 and 461 attempts/s with the index on, with it off, and on the hot spot), one of two (with strategy 5) with
0.000 retries and 0 failures in every one of its 10 table rows, and its p99 at 16 workers was 73 ms against 187 to 1,180 ms for strategies 3, 4 and 5. Strategy 5 (advisory locks) is the named fallback. Strategy 2 works but needs a mutable column the design forbids. Strategy 3 pays
for itself in retries and tail latency. Strategy 4 alone is not a strategy: with the index dropped it matched every attempt.

### What each line of the task's Build text maps to

| Build text                          | Where                                                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Strategy 2, optimistic              | `src/strategies/optimistic-version.ts`; `version` column on `spike_record` (`sql/schema.sql`, `prisma/schema.prisma`)          |
| Strategy 3, serializable with retry | `src/strategies/serializable-retry.ts`; the isolation level now comes from the strategy (`src/attempt.ts`)                     |
| Strategy 4, index only              | `src/strategies/index-only.ts`; `expectedFailures` lets `judge()` count its unique violations without failing it (`report.ts`) |
| Strategy 5, advisory locks          | `src/strategies/advisory-lock.ts`                                                                                              |
| Measurements                        | Report columns `conflict retries` and `retries/ok` added; `--markdown` prints the tables below                                 |
| Also test: transaction timeout      | `test/spike-1.db.test.ts`, "Also test", three tests                                                                            |
| Also test: `SKIP LOCKED`            | Same describe block, one test                                                                                                  |
| `RESULT.md` and an ADR              | This file, and `docs/adr/0017-locking-strategy.md`                                                                             |

### Run it

From the repository root, with `SPIKE_1_DATABASE_URL` in `.env` (`docs/SETUP.md`, "Spike 1"). The Prisma schema gained a `version` column,
so regenerate the client first: `pnpm --filter @parity/spike-1 generate` (a plain `pnpm install` does it too).

```
pnpm --filter @parity/spike-1 typecheck
pnpm --filter @parity/spike-1 test:db
pnpm --filter @parity/spike-1 exec vitest run --exclude "**/*.db.test.ts"
```

Then one `spike:run` per row of the tables below, for example
`pnpm --filter @parity/spike-1 spike:run --strategy optimistic-version --markdown`. Defaults: 10,000 attempts at 2, 4, 8 and 16 workers,
pool 1,000, seed 1, 5 retries. Add `--index off` to drop the unique index, `--max-retries 20` for the generous retry budget, and
`--pool 60 --round-size 200 --workers 8,16` for the hot spot. Exit code 0 is PASS, 1 means the run found a problem, 2 means bad
arguments or environment.

### The numbers (the owner's run, PostgreSQL 17)

Columns: `matched` and `rejected` are answers. `failed` counts attempts that ended in an error after their retries; for strategy 4 they
are unique violations, shown again in `unique viol.`, and `judge()` does not fail the run for them. `deadlock retries` and
`conflict retries` count the extra transactions the workers ran (conflict is a 40001 for strategy 3 and a version mismatch for
strategy 2). `retries/ok` is all retries divided by the attempts that did not end in an error. `double` is what the auditor found by
reading the rows, summed over the rounds, never by trusting the index.

#### Index on

**1 for-update-ordered, index on: PASS**

| workers | attempts | matched | rejected | double | deadlock retries | conflict retries | retries/ok | failed | unique viol. | attempts/s | p50 ms | p95 ms | p99 ms |
| ------: | -------: | ------: | -------: | -----: | ---------------: | ---------------: | ---------: | -----: | -----------: | ---------: | -----: | -----: | -----: |
|       2 |    10000 |    4613 |     5387 |      0 |                0 |                0 |      0.000 |      0 |            0 |        230 |    8.4 |   12.7 |   16.9 |
|       4 |    10000 |    4571 |     5429 |      0 |                0 |                0 |      0.000 |      0 |            0 |        372 |    9.9 |   16.1 |   28.1 |
|       8 |    10000 |    4550 |     5450 |      0 |                0 |                0 |      0.000 |      0 |            0 |        502 |   14.3 |   25.9 |   39.3 |
|      16 |    10000 |    4523 |     5477 |      0 |                0 |                0 |      0.000 |      0 |            0 |        632 |   21.9 |   39.9 |   73.4 |

**2 optimistic-version, index on: PASS**

| workers | attempts | matched | rejected | double | deadlock retries | conflict retries | retries/ok | failed | unique viol. | attempts/s | p50 ms | p95 ms | p99 ms |
| ------: | -------: | ------: | -------: | -----: | ---------------: | ---------------: | ---------: | -----: | -----------: | ---------: | -----: | -----: | -----: |
|       2 |    10000 |    4606 |     5394 |      0 |                0 |               16 |      0.002 |      0 |            0 |         63 |   21.9 |   74.9 |  197.0 |
|       4 |    10000 |    4561 |     5439 |      0 |                0 |               51 |      0.005 |      0 |            0 |        221 |   14.0 |   35.2 |   65.8 |
|       8 |    10000 |    4553 |     5447 |      0 |                0 |               91 |      0.009 |      0 |            0 |        505 |   13.0 |   27.0 |   37.6 |
|      16 |    10000 |    4523 |     5477 |      0 |                0 |              159 |      0.016 |      0 |            0 |        490 |   26.2 |   55.1 |   81.7 |

**3 serializable-retry, index on, 5 retries: FAIL (expected)**

| workers | attempts | matched | rejected | double | deadlock retries | conflict retries | retries/ok | failed | unique viol. | attempts/s | p50 ms | p95 ms | p99 ms |
| ------: | -------: | ------: | -------: | -----: | ---------------: | ---------------: | ---------: | -----: | -----------: | ---------: | -----: | -----: | -----: |
|       2 |    10000 |    4607 |     5393 |      0 |                0 |              720 |      0.072 |      0 |            0 |         98 |   13.9 |   51.0 |  118.0 |
|       4 |    10000 |    4561 |     5365 |      0 |                0 |             2595 |      0.261 |     74 |            0 |        111 |   14.9 |  121.6 |  344.4 |
|       8 |    10000 |    4516 |     5303 |      0 |                0 |             4313 |      0.439 |    181 |            0 |         76 |   22.7 |  281.9 |  536.8 |
|      16 |    10000 |    4353 |     5141 |      0 |                0 |             8726 |      0.919 |    506 |            0 |         75 |   78.0 |  756.5 | 1180.2 |

**3 serializable-retry, index on, 20 retries: PASS**

| workers | attempts | matched | rejected | double | deadlock retries | conflict retries | retries/ok | failed | unique viol. | attempts/s | p50 ms | p95 ms | p99 ms |
| ------: | -------: | ------: | -------: | -----: | ---------------: | ---------------: | ---------: | -----: | -----------: | ---------: | -----: | -----: | -----: |
|       2 |    10000 |    4608 |     5392 |      0 |                0 |              559 |      0.056 |      0 |            0 |        186 |    8.3 |   27.1 |   53.6 |
|       4 |    10000 |    4567 |     5433 |      0 |                0 |             1806 |      0.181 |      0 |            0 |        195 |    8.1 |   42.8 |  160.2 |
|       8 |    10000 |    4548 |     5452 |      0 |                0 |             3061 |      0.306 |      0 |            0 |        232 |    9.2 |   76.0 |  425.8 |
|      16 |    10000 |    4578 |     5422 |      0 |                0 |             5892 |      0.589 |      0 |            0 |        149 |   16.7 |  264.7 | 1049.6 |

**4 index-only, index on: PASS**

| workers | attempts | matched | rejected | double | deadlock retries | conflict retries | retries/ok | failed | unique viol. | attempts/s | p50 ms | p95 ms | p99 ms |
| ------: | -------: | ------: | -------: | -----: | ---------------: | ---------------: | ---------: | -----: | -----------: | ---------: | -----: | -----: | -----: |
|       2 |    10000 |    4613 |        0 |      0 |                0 |                0 |      0.000 |   5387 |         5387 |        199 |    9.3 |   13.5 |   16.5 |
|       4 |    10000 |    4573 |        0 |      0 |                0 |                0 |      0.000 |   5427 |         5427 |        340 |   11.3 |   16.2 |   19.6 |
|       8 |    10000 |    4544 |        0 |      0 |                0 |                0 |      0.000 |   5456 |         5456 |        375 |   18.3 |   35.1 |   56.1 |
|      16 |    10000 |    4530 |        0 |      0 |                0 |                0 |      0.000 |   5470 |         5470 |        180 |   72.6 |  166.5 |  293.2 |

**5 advisory-lock, index on: PASS**

| workers | attempts | matched | rejected | double | deadlock retries | conflict retries | retries/ok | failed | unique viol. | attempts/s | p50 ms | p95 ms | p99 ms |
| ------: | -------: | ------: | -------: | -----: | ---------------: | ---------------: | ---------: | -----: | -----------: | ---------: | -----: | -----: | -----: |
|       2 |    10000 |    4616 |     5384 |      0 |                0 |                0 |      0.000 |      0 |            0 |        120 |   14.0 |   27.2 |   45.5 |
|       4 |    10000 |    4566 |     5434 |      0 |                0 |                0 |      0.000 |      0 |            0 |        205 |   17.2 |   31.4 |   58.7 |
|       8 |    10000 |    4545 |     5455 |      0 |                0 |                0 |      0.000 |      0 |            0 |        310 |   24.0 |   38.6 |   49.1 |
|      16 |    10000 |    4532 |     5468 |      0 |                0 |                0 |      0.000 |      0 |            0 |        304 |   44.3 |   83.6 |  186.5 |

#### Index off (the strategy alone has to hold)

**1 for-update-ordered, index off: PASS**

| workers | attempts | matched | rejected | double | deadlock retries | conflict retries | retries/ok | failed | unique viol. | attempts/s | p50 ms | p95 ms | p99 ms |
| ------: | -------: | ------: | -------: | -----: | ---------------: | ---------------: | ---------: | -----: | -----------: | ---------: | -----: | -----: | -----: |
|       2 |    10000 |    4612 |     5388 |      0 |                0 |                0 |      0.000 |      0 |            0 |        223 |    8.6 |   13.3 |   15.9 |
|       4 |    10000 |    4573 |     5427 |      0 |                0 |                0 |      0.000 |      0 |            0 |        324 |   11.0 |   19.3 |   45.0 |
|       8 |    10000 |    4552 |     5448 |      0 |                0 |                0 |      0.000 |      0 |            0 |        429 |   17.2 |   28.4 |   34.5 |
|      16 |    10000 |    4540 |     5460 |      0 |                0 |                0 |      0.000 |      0 |            0 |        422 |   32.7 |   59.8 |   87.4 |

**2 optimistic-version, index off: PASS**

| workers | attempts | matched | rejected | double | deadlock retries | conflict retries | retries/ok | failed | unique viol. | attempts/s | p50 ms | p95 ms | p99 ms |
| ------: | -------: | ------: | -------: | -----: | ---------------: | ---------------: | ---------: | -----: | -----------: | ---------: | -----: | -----: | -----: |
|       2 |    10000 |    4612 |     5388 |      0 |                0 |               12 |      0.001 |      0 |            0 |        141 |   12.0 |   25.7 |   31.3 |
|       4 |    10000 |    4564 |     5436 |      0 |                0 |               46 |      0.005 |      0 |            0 |        142 |   23.9 |   50.7 |   73.4 |
|       8 |    10000 |    4546 |     5454 |      0 |                0 |               68 |      0.007 |      0 |            0 |        206 |   33.1 |   69.5 |   92.3 |
|      16 |    10000 |    4534 |     5466 |      0 |                0 |              162 |      0.016 |      0 |            0 |        204 |   62.3 |  146.2 |  224.6 |

**3 serializable-retry, index off, 5 retries: FAIL (expected)**

| workers | attempts | matched | rejected | double | deadlock retries | conflict retries | retries/ok | failed | unique viol. | attempts/s | p50 ms | p95 ms | p99 ms |
| ------: | -------: | ------: | -------: | -----: | ---------------: | ---------------: | ---------: | -----: | -----------: | ---------: | -----: | -----: | -----: |
|       2 |    10000 |    4593 |     5382 |      0 |                0 |             1751 |      0.176 |     25 |            0 |        114 |    8.8 |   46.5 |  194.1 |
|       4 |    10000 |    4472 |     5327 |      0 |                0 |             4878 |      0.498 |    201 |            0 |         92 |   11.8 |  200.1 |  345.2 |
|       8 |    10000 |    4337 |     5086 |      0 |                0 |             8538 |      0.906 |    577 |            0 |        138 |   13.8 |  284.3 |  339.7 |
|      16 |    10000 |    4148 |     4660 |      0 |                0 |            12173 |      1.382 |   1192 |            0 |        153 |   23.9 |  367.7 |  427.4 |

**5 advisory-lock, index off: PASS**

| workers | attempts | matched | rejected | double | deadlock retries | conflict retries | retries/ok | failed | unique viol. | attempts/s | p50 ms | p95 ms | p99 ms |
| ------: | -------: | ------: | -------: | -----: | ---------------: | ---------------: | ---------: | -----: | -----------: | ---------: | -----: | -----: | -----: |
|       2 |    10000 |    4615 |     5385 |      0 |                0 |                0 |      0.000 |      0 |            0 |        105 |   15.2 |   26.5 |   46.5 |
|       4 |    10000 |    4570 |     5430 |      0 |                0 |                0 |      0.000 |      0 |            0 |        130 |   21.8 |   58.2 |  152.5 |
|       8 |    10000 |    4548 |     5452 |      0 |                0 |                0 |      0.000 |      0 |            0 |        217 |   29.0 |   58.6 |  268.7 |
|      16 |    10000 |    4537 |     5463 |      0 |                0 |                0 |      0.000 |      0 |            0 |        262 |   50.8 |   98.4 |  268.8 |

**4 index-only, index off: FAIL (expected)**

| workers | attempts | matched | rejected | double | deadlock retries | conflict retries | retries/ok | failed | unique viol. | attempts/s | p50 ms | p95 ms | p99 ms |
| ------: | -------: | ------: | -------: | -----: | ---------------: | ---------------: | ---------: | -----: | -----------: | ---------: | -----: | -----: | -----: |
|       2 |    10000 |    9999 |        0 |   7093 |                0 |                0 |      0.000 |      1 |            0 |        121 |   13.1 |   20.2 |   45.8 |
|       4 |    10000 |   10000 |        0 |   7193 |                0 |                0 |      0.000 |      0 |            0 |        255 |   13.8 |   20.2 |   31.1 |
|       8 |    10000 |   10000 |        0 |   7121 |                0 |                0 |      0.000 |      0 |            0 |        284 |   23.7 |   40.8 |   64.0 |
|      16 |    10000 |   10000 |        0 |   7144 |                0 |                0 |      0.000 |      0 |            0 |        341 |   37.5 |   75.4 |  150.5 |

#### Hot spot (`--pool 60 --round-size 200`)

**1 for-update-ordered, hot spot: PASS**

| workers | attempts | matched | rejected | double | deadlock retries | conflict retries | retries/ok | failed | unique viol. | attempts/s | p50 ms | p95 ms | p99 ms |
| ------: | -------: | ------: | -------: | -----: | ---------------: | ---------------: | ---------: | -----: | -----------: | ---------: | -----: | -----: | -----: |
|       8 |    10000 |    1489 |     8511 |      0 |                0 |                0 |      0.000 |      0 |            0 |        349 |   17.2 |   35.3 |   95.0 |
|      16 |    10000 |    1496 |     8504 |      0 |                0 |                0 |      0.000 |      0 |            0 |        461 |   26.0 |   60.9 |  100.4 |

**2 optimistic-version, hot spot: PASS**

| workers | attempts | matched | rejected | double | deadlock retries | conflict retries | retries/ok | failed | unique viol. | attempts/s | p50 ms | p95 ms | p99 ms |
| ------: | -------: | ------: | -------: | -----: | ---------------: | ---------------: | ---------: | -----: | -----------: | ---------: | -----: | -----: | -----: |
|       8 |    10000 |    1483 |     8517 |      0 |                0 |              251 |      0.025 |      0 |            0 |        414 |   12.5 |   37.6 |  140.2 |
|      16 |    10000 |    1475 |     8525 |      0 |                0 |              583 |      0.058 |      0 |            0 |        402 |   23.5 |   87.6 |  270.9 |

**5 advisory-lock, hot spot: PASS**

| workers | attempts | matched | rejected | double | deadlock retries | conflict retries | retries/ok | failed | unique viol. | attempts/s | p50 ms | p95 ms | p99 ms |
| ------: | -------: | ------: | -------: | -----: | ---------------: | ---------------: | ---------: | -----: | -----------: | ---------: | -----: | -----: | -----: |
|       8 |    10000 |    1482 |     8518 |      0 |                0 |                0 |      0.000 |      0 |            0 |        355 |   19.4 |   35.9 |   49.0 |
|      16 |    10000 |    1506 |     8494 |      0 |                0 |                0 |      0.000 |      0 |            0 |        265 |   38.5 |  117.1 |  428.9 |

### Decision

The rule is in ADR 0017 and was written before the run. At 16 workers, against strategy 1 on the same machine:

| Strategy             | 1. No doubles, index on and off                        | 2. No attempt out of 5 retries | 3. Retries/ok at 16 at most 0.1 | 4. Throughput at least 50% of strategy 1 (index on / off / hot spot) | Adoptable                |
| -------------------- | ------------------------------------------------------ | ------------------------------ | ------------------------------- | -------------------------------------------------------------------- | ------------------------ |
| 1 for-update-ordered | yes                                                    | yes                            | 0.000, 0.000, 0.000             | reference: 632 / 422 / 461 attempts/s                                | yes                      |
| 2 optimistic-version | yes                                                    | yes                            | 0.016, 0.016, 0.058             | 78% / 48% / 87%                                                      | yes, by a hair (one 48%) |
| 3 serializable-retry | yes                                                    | **no**: 506 on, 1,192 off      | **no**: 0.919 (0.589 with 20)   | **no**: 12% (24% with 20 retries)                                    | no                       |
| 4 index-only         | **no**: about 7,100 doubled records with the index off | not applicable                 | not applicable                  | not applicable                                                       | no                       |
| 5 advisory-lock      | yes                                                    | yes                            | 0.000, 0.000, 0.000             | 48% / 62% / 57%                                                      | yes, by a hair (one 48%) |

Several are adoptable, so the tie-break applies: strategy 1 unless strategy 5 beats it by more than 25% at 16 workers in both the
matrix and the hot spot. Strategy 5 is slower than strategy 1 in every pair (304 against 632, 262 against 422, 265 against 461), so
**strategy 1 is chosen**. Strategy 2 also fails on a ground the numbers cannot show: it needs a `version` column on `source_record`, and
that table's only mutable columns are the voiding ones. The two "by a hair" cells (strategy 2 with the index off, 204 against the 211 needed; strategy 5 with the index on, 304 against the
316 needed) would not change the outcome either way. Rule 4 is read per pair of runs. Read only on the index-on matrix, strategy 2
passes and strategy 5 misses; read only on the index-off and hot-spot pairs, strategy 5 passes and strategy 2 misses.

### Findings

1. **A serialization failure at commit is not a `PrismaClientKnownRequestError`, and the T0b.7 classifier missed it.** Under
   SERIALIZABLE, Postgres aborts with 40001 either at a statement (Prisma reports P2034 with `40001` inside `meta`) or at `COMMIT`
   (Prisma throws a bare `DriverAdapterError`: no `code`, no `meta`, and `cause` is `{ originalCode: "40001", kind:
"TransactionWriteConflict" }`). In a loop of 40 write-skew pairs, 13 aborts came as the first shape and 27 as the second. The old
   `signalsOf` read neither field off the cause, so strategy 3 would have counted every commit-time abort as `unknown` and not retried
   it. Fixed in `src/errors.ts` (reads `originalCode`) with a unit test shaped like the real error and a database test that provokes
   both shapes. In the owner's run, apart from the rare cases in finding 12, strategy 3 failed only as `serialization_failure` (a
   classified, retryable kind that ran out of retries), which is the fix working. Whoever writes the real retry code (T4b) must classify both shapes.
2. **Prisma's `timeout` does not interrupt a statement that is waiting for a lock.** A transaction with `timeout: 500` waiting behind a
   `FOR UPDATE` was still waiting 1.5 seconds later, and failed with `P2028` only after the holder released. The only things that bound
   the wait are the holder finishing and a Postgres setting. `SET LOCAL lock_timeout = '300ms'` inside the transaction does bound it:
   the waiter failed fast with `55P03`. `55P03` is not one of our error kinds, so today it classifies as `unknown`. Both facts are
   pinned by tests. For T4b.2: set `lock_timeout` below the transaction timeout on every matching transaction, and add a kind for it.
3. **A transaction that outlives its `timeout` is rolled back whole.** A match inserted and then followed by a 1.5 s sleep under
   `timeout: 500` failed as `transaction_timeout` (P2028) and left no match behind.
4. **`FOR UPDATE SKIP LOCKED` works through `$queryRaw` on the transaction client.** With two rows held by another open transaction,
   a claim of five rows returned five rows that were not the held ones, without waiting.
5. **`pg_advisory_xact_lock` has the same Prisma problem as `pg_sleep`: it returns `void`.** A bare `SELECT pg_advisory_xact_lock(...)`
   cannot be read. Wrapping it as `SELECT count(*)::int FROM (SELECT pg_advisory_xact_lock(...)) AS l` runs it and returns an integer;
   a test reads `pg_locks` to prove the lock is held until commit and released after.
6. **Strategy 4 is the net, and a net alone is expensive.** With the index on, 20 concurrent writers on the same three records give
   exactly one match and nineteen unique violations (through Prisma, as `ARCHITECTURE.md` section 9 asks). In the matrix, 5,470 of
   10,000 attempts at 16 workers ended as a rolled-back transaction with a 23505, because nothing looks first. That cost shows: 180
   attempts/s and p99 293 ms at 16 workers, against 632 and 73 ms for strategy 1, which does more work per attempt. With the index
   dropped every attempt matched (10,000 of 10,000 at 4, 8 and 16 workers; 9,999 at 2) and the auditor found about 7,100 doubled records per
   run, so the index is the net and not an optional extra. The variant most code would write, look first and let the index catch only
   the race, is `control-no-lock` without its 5 ms pause.
7. **Strategy 2 is correct, and cannot be adopted as the design stands.** The compare-and-swap works with and without the index (a test
   holds a second transaction on the row and shows 0 rows updated after the wait, then a `serialization_failure` and a full rollback).
   It needs a `version` column on `source_record`, whose only mutable columns are the voiding ones (the real version is on `match`,
   migration 0007), and a record's version would move when any leg matches it, so a match on one leg could conflict with an attempt on
   another for nothing. Its numbers are good: 0.016 retries per ok attempt at 16 workers, 0.058 on the hot spot, and **no deadlock in
   any of its roughly 100,000 attempts** (the rows arrive in heap order, the same for every attempt, but nothing guarantees it).
8. **Strategy 3 is correct and pays in retries.** SSI alone, with no index, gave zero double matches in every run. The cost is in the
   tables: at 16 workers with the index on, 0.919 retries per ok attempt and 506 of 10,000 attempts out of 5 retries, p99 1,180 ms;
   with the index off, 1.382 and 1,192 (12%). Twenty retries make the index-on run pass, at 0.589 retries per ok attempt, 149
   attempts/s and p99 1,050 ms. With the index on, the loser gets 40001, not 23505, as Postgres promises when the transaction read the
   key first; no unique violation appeared in any run.
9. **Strategy 5 is correct and the quietest.** No retries and no deadlock in any run, including attempts that ask for the same records
   in opposite orders (a test requires an empty retry list). It protects only code that takes the lock.
10. **The claim in section 9 for strategy 5 holds, and it is small.** `FOR UPDATE` on 50 records wrote about 2.8 KB of WAL (about 57 bytes
    per locked record) in two measurements; 50 advisory locks wrote none (PostgreSQL 16, one session, nothing else running).
    Reproduce with `SELECT pg_current_wal_insert_lsn()` before and after the statement inside `BEGIN ... COMMIT`, and
    `pg_wal_lsn_diff`. For a 4-record match that is about 230 bytes per attempt, against the match and item rows the attempt writes anyway.
    That saving did not buy speed: see finding 13.
11. **The `judge()` rule needed one change, and it is the only change to the verdict logic.** A strategy may now declare error kinds
    that are its normal way of losing (`expectedFailures`). Only strategy 4 does, only for `unique_violation`. Every other kind still
    fails the run, and a double match still fails it, so strategy 4 with the index off is correctly FAIL.
12. **Three rare errors were not caused by locking, and they did not occur for strategies 1, 2 or 5.** In strategy 3 (index on, 5
    retries, 8 workers) one attempt ended as `unknown` with `Cannot read properties of null (reading 'id')` and five as
    `transaction_timeout`; in strategy 4 with the index off at 2 workers (no lock wait is expected there) one attempt ended as
    `transaction_timeout`. The first message comes from `createMatch` reading `match.id`: `tx.spike_match.create(...)` resolved to
    `null` instead of throwing, which is the only way `match.id` can fail there, and it happened once under SERIALIZABLE; the TypeError rolled the attempt back, so
    nothing was written, and the audit's double count stayed 0. The author could not reproduce it in 30,000 further strategy-3 attempts
    (8 and 16 workers, index on and off) and has no stack trace from the owner's run, so the cause is a reading of the code, not a
    proof. A transaction timeout with nothing to wait for points at a stall on the machine (a checkpoint, a pause), not at the
    strategy. For T4b.2: treat a create that resolves `null` as a failure that rolls back, and do not count every `transaction_timeout`
    as a locking problem.
13. **Advisory locks were about half as fast as `FOR UPDATE`, which the WAL saving does not explain away.** At 16 workers, index on:
    304 against 632 attempts/s, p99 187 against 73 ms. The likely cause is round trips: strategy 5 takes one statement per lock, in
    sorted order, where strategy 1 locks the whole set in one. This was not isolated by a test.
14. **Dropping the index slows every strategy that re-checks, not only the net.** Strategy 1 at 16 workers did 632 attempts/s with the
    index on and 422 with it off. The re-check `SELECT ... WHERE source_record_id = ANY(...) AND leg = $2 AND is_active` reads the same
    partial index, so without it the re-check scans the items table. The index-off rows prove safety, not the price of the net.

### What 1B does not prove

- **Variance.** One run per cell, no confidence intervals. The gaps that decided the choice are large (632 against 304, 0.000 against
  0.919); the two near-misses of rule 4 are within noise and were treated as such.
- **The cause of finding 12.** One `null` create and six timeouts in roughly 500,000 attempts across all runs, none outside strategies 3
  and 4.
- **The real schema.** The spike tables have no triggers, RLS or runtime roles, and `is_active` is never flipped. Reversal, voiding and
  the `match` row's own lock belong to T4b.5, on the real code.
- **More than one leg at a time.** Every run uses one leg. The rule that a record may be active in two different legs (section 3.8) is
  covered by one test of the auditor, not by a contention run.
- **WAL volume and bloat over time.** Finding 10 is one statement. Whether row locks cause measurable bloat on `source_record` over weeks
  was not measured.
- **Retry parameters for production.** The spike uses a 5 ms base back-off, doubling with jitter, and 5 retries (20 for one run). T4b.2
  chooses real ones, and the value of `lock_timeout`.

### For T4b.2, T4b.5 and T0b.14

Applied in this task: BUILD_PLAN.md (T0b.8 ticked; T4b.2 and T4b.5 builds; the locking risk row) and ARCHITECTURE.md (section 3.8
settled, its layer 4 corrected, the section 12 transactions row). Still for T0b.14:

- **ARCHITECTURE.md section 9, Spike 1:** record the date it passed and the answers (findings 1 to 14, the tables). The pass criterion
  "the target rate" has no number in the docs; ADR 0017's rule stands in for it, so say that there.
- **ARCHITECTURE.md "What the spikes change":** the Spike 1 rows become outcomes, not branches: "passes with locking plus index" is
  what happened, and section 3.8 stands.
- **docs/SETUP.md, "Spike 1"** (not in the snapshot given to the author of 1B): the five strategy names; `--markdown`; the Prisma
  regeneration step; 62 database tests and 124 unit tests; the time of the full matrix on your machine.
- **DATA_MODEL.md** was not in the snapshot either. Nothing in the spike contradicts section 4.7's index and composite foreign key;
  check that file for any text that assumes a locking strategy or a version column on records.
- **BACKEND_CONTRACT.md:** nothing changes.