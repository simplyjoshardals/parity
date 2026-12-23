# ADR 0006: Fastify skeleton

Status: Accepted, 6 Dec 2026 (task T0.6)

## Context

BUILD_PLAN T0.6 asks for the API's app factory with a correlation id, Pino logging, a
problem+json error handler, Helmet, `/healthz` and `/readyz`, tested with `inject()`.
`packages/contracts` (T0.7) does not exist yet, so the Problem shape and the error codes could not
be imported. BACKEND_CONTRACT.md had no code for "a dependency is down" and did not say where the
probes live.

## Decisions

1. **`buildApp()` never listens.** `apps/api/src/app.ts` builds and returns the instance, so tests
   call `inject()` with no port and no network. `server.ts` is the only process entry: it reads
   the environment, listens, and closes on SIGTERM and SIGINT (10 second limit). Registration order
   is fixed in one place: correlation id, Helmet, error handlers, routes. The handlers must exist
   before the routes that use them.
2. **Versions are exact and in the catalog:** `fastify` 5.12.8, `@fastify/helmet` 13.2.0,
   `fastify-plugin` 6.0.1. Helmet 13.2.1 was two days old, so the same two-week rule as ADR 0001
   skipped it. Pino ships inside Fastify, so there is no direct `pino` dependency, and no
   `pino-pretty`: development logs are plain JSON lines.
3. **The correlation id is validated input.** It is a server option (`genReqId`), because Fastify
   binds the request's logger to the id before any hook runs. A caller's `X-Correlation-Id` is kept
   only if it matches `[A-Za-z0-9._-]{1,64}`, otherwise the API makes one (`c-` and 8 hex digits).
   Fastify's own header handling is switched off (`requestIdHeader: false`), because it would
   put any string, of any length, into the logs. A hook echoes the id on every response. The log
   key is `correlationId`, the same name as in the error body. It is set through `logController`,
   because the top-level `requestIdLogLabel` option is deprecated in 5.12 and removed in Fastify 6.
4. **One error handler, problem+json only.** `src/problem.ts` holds the Problem type, the code
   table and `ProblemError`, which routes and use cases throw to answer with a specific code.
   `src/plugins/errors.ts` maps everything else:
   | What happened | Code (HTTP) |
   | --- | --- |
   | `ProblemError` | its own code |
   | Schema validation failure | `VALIDATION_FAILED` (422) with `errors[]` |
   | Body that is not valid JSON, empty JSON body, bad content length | `VALIDATION_FAILED` (422) |
   | Body over the route limit | `FILE_TOO_LARGE` (413) |
   | Content type with no parser | `UNSUPPORTED_FILE_TYPE` (415) |
   | No such route | `NOT_FOUND` (404) |
   | Anything else | `INTERNAL_ERROR` (500), fixed text |

   No exception message, stack or path ever reaches a response. The real error goes to the log,
   with the id the caller was shown. Update, T0.7 (ADR 0007): the Problem type and the code table moved
   to `packages/contracts`, whose `errors.test.ts` now does the check against BACKEND_CONTRACT.md, in
   both directions. The API keeps only the wording.
5. **Contract changes made with this task** (BACKEND_CONTRACT.md): a new code
   `SERVICE_UNAVAILABLE` (503); the "When" text of `VALIDATION_FAILED`, `FILE_TOO_LARGE` and
   `UNSUPPORTED_FILE_TYPE` widened from uploads to request bodies in general; a "Probes" row and the
   accepted id format in the conventions table.
6. **Probes sit at the root.** `/healthz` and `/readyz` are outside `/api/v1`, and Caddy (T0.13)
   forwards only `/api/*`, so they are reachable by the orchestrator and on localhost, not from
   the internet. `/healthz` never touches a dependency. `/readyz` runs the readiness checks in
   parallel, each limited to 2 seconds, and answers 503 `SERVICE_UNAVAILABLE` naming the failed
   check. The reason goes to the log only. Probe requests are not logged, so a probe every few
   seconds does not fill the log. A failing `/readyz` still logs its own warning.
7. **Postgres access stays in `packages/db`.** The readiness check is injected into `buildApp()`.
   `server.ts` supplies the database check from `pingDatabase()`, a new three-line function in
   `packages/db`, and passes a failure through the existing `classifyDatabaseError`, which masks
   passwords.
8. **The API validates its own environment** (`src/config.ts`): `HOST`, `PORT`, `LOG_LEVEL`,
   `DATABASE_URL`, reporting every problem at once. It does not use `parseDatabaseEnv`, which
   also demands `MIGRATION_DATABASE_URL`: the running API must never hold the owner login.
9. **Helmet keeps its defaults.** This API returns only JSON, so a strict policy costs nothing.
   The OpenAPI page (T0b.5) will need an exception, in non-production only. Update, T0b.5 (ADR 0016,
   3E): the spike produced the OpenAPI document but not the page, so the exception waits for the slice
   that serves it.
10. **Log redaction** masks `authorization`, `cookie` and `set-cookie` paths. Fastify's default
    request serializer already leaves headers out, so this is a second lock. A test proves it
    works by adding a serializer that keeps headers.

## Findings that matter for T0b.5 and T0.7

Measured with `inject()` on Fastify 5.12.8:

- **The built-in validator coerces types.** A JSON number `7` was accepted for a field declared as
  a string. Money must be a decimal string (BACKEND_CONTRACT.md section 1), so whichever validator
  T0b.5 chooses must not coerce, and T0.7's "rejects a float amount" test has to run through a
  route, not only through the schema.
- **It stops at the first error.** Contract field errors want every failing field, so T0b.5 must
  turn on all-errors reporting in the validator it picks.
- **The default parser accepts `text/plain`** and passes the string on, so a route that expects an
  object has to validate it, never assume.
- Fastify's default body limit (1 MiB) applies to every route. Webhooks and uploads set their own.

Update, T0b.5 (ADR 0016, 3E): the first two are closed by `fastify-type-provider-zod` 7.0.0, which
validates with Zod (no coercion, every failing field reported), proved through routes. The
`text/plain` case is refused with a field error at path `body`. The body limit does not apply to a
multipart route: the multipart limits are the only bound there.

Update, T0b.15: `apps/api` now uses the provider's validator and serializer for every route. The
error handler reads the provider's validation errors (a missing value is `REQUIRED`), maps the
multipart codes, sends `Connection: close` on a `413`, and answers `500` when a response does not
match its schema. A plain JSON Schema on a route no longer works: route schemas are Zod.

## Not in T0.6

CORS (single origin: left disabled), rate limiting (T0b.3, T0b.6), `trustProxy` (T0b.6, T0.13),
OpenAPI (T0b.5), an `api` service in Compose (T0.13), the `current` field of a problem
(`VERSION_CONFLICT`), and authentication. `server.ts` has no automated test: it needs a real
database, so it is checked by hand (docs/SETUP.md, "API").

Update, T0.13 (ADR 0013): the proxy is built. `trustProxy` stays with T0b.6, which owns the login rate
limit keyed by client IP, and the `api` service in Compose was not needed: Caddy reaches the API on the
host.

## Consequences

- `pnpm-lock.yaml` changes and must be committed, because CI installs with `--frozen-lockfile`.
- `apps/api` now depends on `@parity/db`, in the allowed direction (apps to packages).
- `pnpm test` at the root also runs `apps/api/test`, so CI covers the API with no workflow change.
