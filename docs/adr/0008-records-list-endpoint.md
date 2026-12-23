# ADR 0008: Records list endpoint (T0.8)

Status: Accepted, 6 Dec 2026 (task T0.8)

## Context

BUILD_PLAN T0.8 asks for the first real endpoint: `GET /api/v1/records`, minimal, with keyset
pagination over `source_record` through a repository and a temporary unauthenticated mode for
development. It is the first code that reads the database on behalf of a caller, so it sets the
pattern for every list that follows. Three things in the existing design did not fit as written: the
contract's list item needs a `trail` that is not derivable until T2.1 and T2.2, `occurred_at` has
microsecond precision while JavaScript dates have milliseconds, and there is no sign-in to protect
anything yet.

## Decisions

1. **The list answers with rows, not list items.** `RecordRowSchema` is the contract's list item
   without `trail`. `RecordListItemSchema` is now `RecordRowSchema.extend({ trail })`, so the two
   cannot drift. The endpoint answers `pageOf(RecordRowSchema)` until T2.x. A fake trail would be
   false data on a money screen. BACKEND_CONTRACT.md section 3.3 says so.
2. **Keyset on `(occurred_at, id)`, newest first, voided excluded.** The id breaks ties, so the order
   is total and no row can fall between pages or appear on two. The repository asks for one row more
   than the limit to learn whether another page exists, which needs no count and never produces an
   empty last page.
3. **Timestamps stay text from the database to the cursor.** The query formats `occurred_at` with six
   decimals in the database and compares the cursor's text back with a row comparison
   `(occurred_at, id) < ($1::timestamptz, $2::uuid)`. JavaScript never parses it. A cursor built from a
   `Date` would round to milliseconds and repeat or skip rows that differ below a millisecond; the
   seed (whole seconds, no ties) would never show that. Dates (`value_date`) travel as `YYYY-MM-DD`
   text for the same reason: a date has no time zone and must not become a `Date`.
4. **The query is `$queryRaw` as a tagged template, fully parameterised.** Nothing is concatenated
   into SQL. The pieces that vary (the position clause, the limit) are bound values or
   `Prisma.sql` fragments. The repository lives in `packages/db`, takes any client that has
   `$queryRaw` (so a test can pass a transaction), and returns plain rows with bigint amounts.
5. **The cursor is opaque, unsigned and strictly validated.** It is base64url of `{ t, i }`. It grants
   no authority, since it only says where to resume, and every value in it ends up as a bound
   parameter. It is still external input: decoding refuses wrong shapes, extra keys, impossible
   calendar dates, ids that are not uuids, and any spelling other than the exact text this API
   produces. A refused cursor is `VALIDATION_FAILED` with the field error `INVALID_CURSOR` at path
   `cursor`, never a database error. Update, T0b.15: the decoding runs inside the route's query
   schema (`routes/records/query.ts`), so a bad cursor and a bad `limit` are reported together.
6. **Money becomes a string in exactly one place**, `routes/records/map.ts`: bigint to decimal string,
   because JSON cannot carry a bigint and a number would be a float. The same function trims the
   timestamp's zero decimals. Assigning its result to the contract's type makes the compiler check
   that the database enum for `kind` and the contract's list the same values.
7. **Filters are refused until they exist.** The contract says unknown query parameters are rejected,
   so `kind`, `q`, `from` and the rest answer 422 with `UNKNOWN_PARAMETER` per name until T2.x adds them.
8. **A temporary gate with three locks.** There is no sign-in, so a protected route is either refused
   for everyone or, in development, open with a warning:
   - `ALLOW_UNAUTHENTICATED_DEV` is off unless it is exactly `true`. `TRUE`, `1` and `yes` are
     refused as invalid, so a typo cannot switch it on.
   - Off, every request gets `401 UNAUTHENTICATED` before validation, so a stranger learns nothing
     about the query rules, and a cookie or an `Authorization` header opens nothing.
   - On, the API logs a warning at startup and another on every request with its correlation id.
   - `config.ts` refuses to start when it is `true` and `NODE_ENV` is `production`. `NODE_ENV` is new in
     the API's environment: `development` when unset, otherwise `development`, `test` or `production`.

   Routes call `requireAccess` from `src/hooks/dev-access.ts`. Real actor resolution (T1.x) replaces
   that file and the routes do not change.

   Update, T0b.15: `requireAccess` is an `onRequest` hook. Fastify validates a route's schemas
   before `preHandler`, so once the query schema moved onto the route, a `preHandler` gate would
   have answered `422` to a stranger. Whatever replaces this file must also run before validation.
9. **No use case yet.** The route calls the repository through a small injected interface.
   ARCHITECTURE.md rule 4 puts authorisation in `application`, but a read with no business rule and
   no real authorisation does not earn a layer. The first use case arrives with the first write or
   real authorisation (T1.x). This bends the rule deliberately and is recorded here so it ends.
10. **Database tests run against a real database, and skip themselves without one.** Files ending in
    `.db.test.ts` need `SUITE_DATABASE_URL`. `pnpm test:db` builds that from `DATABASE_URL` by swapping
    the database name for `recon_suite` (the API's own login, subject to row-level security) and
    runs only those files. They only read, or write inside a transaction that is always rolled back,
    so the seed is untouched. Ties, one-microsecond gaps and voided records are tested that way,
    because the seed has none. The CI database job runs `pnpm test:db` between the drift check and the
    84 checks, whose fixtures change the counts. `pnpm test` stays database-free, and the `static`
    job is unchanged.

## Findings

- **`source_record_list` cannot serve this ordering.** The index is `(kind, occurred_at DESC, id
  DESC) WHERE voided_at IS NULL`. It leads with `kind`, so an unfiltered newest-first list cannot use
  it for ordering. At 29 rows this does not matter. At the 100k target (T2.3) it will. T2.3's
  benchmark must include this query and choose between a partial index on `(occurred_at DESC, id
  DESC)` and always requiring a `kind`. No schema change was made here.
- Prisma 7.10.1 with the `PrismaPg` adapter returns Postgres `int8` as `bigint` from `$queryRaw`, and
  `text` and `bool` as strings and booleans. `timestamptz` would come back as a millisecond `Date`,
  which is why the query formats it in SQL.
- The tests proved themselves by sabotage: changing `<` to `<=` repeats a row at every page boundary
  (7 failures), truncating to milliseconds fails the microsecond test, removing the id from the order
  fails the tie tests (5 failures), and dropping the voided filter fails the voided test.

## Not in T0.8

Filters, `trail`, record detail, history, real authentication, any schema or index change, and a
seeding command for the dev database. The seed (29 records) lives only in `recon_suite`, so checking
the endpoint by hand means pointing `DATABASE_URL` at that database (docs/SETUP.md, "API").

## Consequences

- `pnpm test:db` is a new command, and a new CI step guarded by `ci-workflow.test.ts`.
- When T1.x changes the `user` table, the voided-record test inserts a user and must be updated with it.
- A database failure while listing is a 500 `INTERNAL_ERROR` with the real error in the log only. A
  readiness-style 503 for a database outage is a decision for a later slice.
- Adding a filter means adding it to the contract, the schema and the repository together.
