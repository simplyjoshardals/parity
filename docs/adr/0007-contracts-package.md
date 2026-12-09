# ADR 0007: Contracts package

Status: Accepted, 6 Dec 2026 (task T0.7)

## Context

The API and the web app are separate processes, so they can disagree about what a request or a
response looks like. BUILD_PLAN T0.7 asks for one package that describes the first shapes once:
money, problem details, pagination, the record list item and the error codes. T0.6 had put a
temporary copy of the problem type and the code table inside `apps/api`.

## Decisions

1. **`zod` 4.6.7, exact, in the catalog** (released 12 Oct 2026, past the two-week rule). The
   package has one entry point, `@parity/contracts`, that re-exports every module. The API and the
   web app import from it and from nothing deeper.
2. **Money is a signed decimal string** (`{ minor, currency }`): digits only, optional minus, no
   leading zeros, no `-0`, no plus sign, no spaces, no exponent, no decimal point, and within the
   signed 64-bit range of the database. A JSON number is a float and is always rejected. The range
   check is a second step (`pipe`), because a refinement written after the pattern still runs when the
   pattern fails, and `BigInt("1e3")` throws instead of rejecting. Money is signed because a
   difference can be negative. Whether an amount must be positive belongs to the field that uses it.
3. **Ids use `z.guid()`, not `z.uuid()`.** Zod 4's `uuid` also demands the RFC version and variant
   bits and rejects some ids that Postgres accepts. `guid` checks the 8-4-4-4-12 hex shape, which is
   what the database guarantees.
4. **Error codes: one table of code to HTTP status, for all 26 codes of the catalogue.** The code
   field of a problem is a strict enum built from that table. A test reads `BACKEND_CONTRACT.md`
   and fails if a code or a status differs in either direction. Titles and detail text stay in the
   API, which keeps wording only for the codes it produces so far and takes every status from the
   shared table, so the two cannot disagree. This replaces the check that ADR 0006 put in the API.
5. **The problem schema has no cross-field rule** (a status that matches its code). A refined object
   cannot be extended or picked later, so that consistency is checked in the API's tests, where
   every problem response is parsed with the shared schema and its status compared with the table.
6. **Query pagination is parsed, not coerced.** `limit` must be 1 to 3 digits and then is converted
   and bounded to 1 to 100, default 50. `z.coerce.number()` accepts `"1e1"` and `" 7 "`, which is
   too loose for input. The cursor is opaque text of 1 to 512 characters. Its encoding, and
   checking that it decodes, belong to the repository that issues it (T0.8). A page always carries
   `nextCursor`, null on the last page, so the end of a list is never implied.
7. **Requests are strict, responses strip.** The contract rejects unknown query parameters, so
   request schemas reject unknown keys. Response schemas drop unknown keys, so an older web build
   keeps working when the API adds a field. Money is shared by both and strips.
8. **The record list item follows DATA_MODEL where the contract example was silent.** `reference`
   and `valueDate` are nullable, because the columns are. `trail.ownStage` is null for a bank debit,
   which has no place on the trail (section 4.1), and `trail.links` always has exactly three
   entries, one per leg. `occurredAt` is an ISO 8601 UTC timestamp with a trailing `Z`, and
   `valueDate` is a calendar date. BACKEND_CONTRACT.md section 3.3 now says so. Update, T0.8 (ADR 0008):
   the schema is split into `RecordRowSchema` (everything but the trail) and `RecordListItemSchema`
   (the row plus the trail), and the list answers with rows until T2.x.
9. **A test converts the schemas to JSON Schema** in both directions, so a change that breaks the
   OpenAPI work of T0b.5 fails in the slice that caused it.
10. **The web workspace proves it reads the same schemas** with a test that imports only
    `@parity/contracts`, parses what the API will send and rejects a float amount. The web app has no
    other code yet.

## Findings (Zod 4.6.7)

- `z.uuid()` rejects `a1b2c3d4-e5f6-a7b8-c9d0-e1f2a3b4c5d6`, which Postgres accepts.
- A refinement runs even after the check before it failed. Guard it, or `pipe` into it.
- `z.iso.datetime()` accepts `Z` with or without fractional seconds and rejects offsets and
  timestamps without a zone. `z.iso.date()` rejects `2026-02-30`.
- Transforms and pipes convert to JSON Schema. The pattern of a piped string is kept for the input
  side and dropped for the output side, so response documentation says "string" for `minor`
  without the pattern. The pattern is enforced when parsing either way.

## Not in T0.7

`fastify-type-provider-zod` and the OpenAPI document (T0b.5), the typed fetch client, job payloads,
every other request and response schema, and the Next.js setting that lets the web build compile this
package (it exports TypeScript source, so Next will need it listed in `transpilePackages`).
Update, T0.11 (ADR 0011): `transpilePackages` was not needed. Relative imports in `src` now end in `.ts`.

## Consequences

- `pnpm-lock.yaml` changes and must be committed.
- Adding an error code means editing `BACKEND_CONTRACT.md` and `src/errors.ts` together. The test
  tells you if you forgot one.
- The typed fetch client must treat an error body that fails `ProblemSchema` (for example a code from
  a newer API) as a generic failure and keep the status, never throw while handling an error.
