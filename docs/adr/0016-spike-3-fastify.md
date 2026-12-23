# ADR 0016: Spike 3, Fastify API, raw-body webhooks and cross-process auth

Status: **Accepted** (all six parts; open items folded into the docs in T0b.14, 22 Dec 2026). Part 3A accepted, 11 Dec 2026 (task T0b.1). Part 3B accepted, 12 Dec 2026 (task T0b.2). Part 3C accepted, 12 Dec 2026 (task T0b.3). Part 3D accepted, 13 Dec 2026 (task T0b.4). Part 3E accepted, 15 Dec 2026 (task T0b.5). Part 3F accepted, 16 Dec 2026 (task T0b.6).

Evidence and test mapping: `spikes/spike-3-fastify/RESULT.md`.

## Context

ARCHITECTURE.md section 9 defines Spike 3 as ten scenarios, and BUILD_PLAN splits it into T0b.1 to
T0b.6. T0b.1 (3A) takes scenarios 1 and 2: a webhook plugin with its own raw-body parser that
verifies Paystack's current `Paystack-Signature` scheme and the deprecated `X-Paystack-Signature`,
and absorbs a duplicate delivery. Done when both scenarios pass as `inject()` tests. T0b.2 (3B) takes
the core of scenario 3: Better Auth mounted in Fastify with the Prisma 7 adapter, sign-in, the
session cookie, a protected route, and a logout that ends the session on the server.

## 3A. Raw-body HMAC (T0b.1)

### Decisions

1. **The spike is a workspace package, `@parity/spike-3`, in `spikes/spike-3-fastify`.**
   `pnpm-workspace.yaml` gains `spikes/*`, so the spike gets the catalog versions, `pnpm -r typecheck`,
   `pnpm lint` and, through the root `vitest run`, a place in `pnpm test` and CI. No app imports it.
   When T8.1 builds the production plugin it copies the code into `apps/api`.
2. **The plugin is not wrapped in `fastify-plugin`.** Without the wrapper Fastify gives the plugin
   its own context, so its `Buffer` parser exists only for its routes and every other route keeps
   JSON parsing. `errors.ts` and `helmet.ts` do use the wrapper, because they must reach every route.
   A negative-control test wraps the same plugin and shows JSON parsing breaking elsewhere.
3. **Inside that context the parsers are replaced:** `removeAllContentTypeParsers()`, then one
   `application/json` parser with `parseAs: "buffer"`. Any other content type gets 415 before the
   handler runs. The body limit is set on the parser and on the route, with a 256 KiB default.
   That default is a placeholder: T8.1 sets the real figure from the payloads captured in T0b.6.
4. **Verification is a pure function** (`verifyPaystackSignature`): raw bytes, header values,
   secrets, the optional secret key and the clock go in, and a typed result comes out
   (`ok` with the scheme and the index of the matching secret, or `ok: false` with a reason of
   `missing_header`, `malformed_header`, `timestamp_out_of_tolerance` or `no_match`). It reads no
   environment and no clock, so the tests control both.
5. **Rules of the verifier**, each with a test:
   - The signed text is `t`, a dot, then the raw bytes. The key is the whole secret, `whsec_` included.
   - `t` is digits only (at most 15). Exactly one `t` is allowed. At most ten `v1` entries.
   - The window is 300 seconds, inclusive, in both directions.
   - Every `v1` entry is compared with the expected MAC of every configured secret, with
     `timingSafeEqual` and no early exit. The `kid` is not used, because the secrets are a plain list.
   - Unknown fields are ignored. A `v1` value without a `:` is read as bare hex, and hex is read
     case-insensitively, so a detail we have not seen on a real capture cannot reject a good delivery.
   - `X-Paystack-Signature` is used only when `Paystack-Signature` is absent. An invalid
     `Paystack-Signature` never falls through to it. With no secret key configured it is refused.
6. **Order inside the route:** size limit, then signature, then dedupe, then `200 {}`. The size
   limit comes first so an unsigned caller can buffer at most the limit. The signature comes before
   the store so an unsigned caller can never touch it, and so an unsigned copy of a stored event
   gets 401, not 200.
7. **Every failure is the same 401** with the body `{"code":"WEBHOOK_SIGNATURE_INVALID"}`, so a
   caller cannot tell which check it failed. The reason goes to the log. The body, the signatures and
   the secrets are never logged (a test checks it).
8. **The plugin fails closed at startup.** It throws if it is given no secret at all, or any blank
   secret, because HMAC with an empty key would let anyone who knows that through.
9. **Duplicates (scenario 2).** The store is a stub: `insertIfNew` answers `inserted` or
   `duplicate`. The dedupe key is a PLACEHOLDER, the SHA-256 of the raw bytes, behind an injectable
   function. A resend is signed again with a new `t`, so the signature can never be the key (the
   test proves two different signatures over one body). Paystack documents no delivery id. T0b.6
   reads real payloads and T8.2 chooses the key. A duplicate answers `200 {}`, the same as a first
   delivery, so Paystack stops retrying.
10. **The spike has its own bare Fastify app in its tests, not `buildApp()`.** `@parity/api` is not
    an importable package, and the plugin has to be proven on its own. So the spike's 401 and 413
    bodies are not problem+json. The production plugin throws `ProblemError` through the real handler.

### Not in 3A

A real captured fixture (T0b.6). A real store, a unique index and the transactional enqueue
(Spike 2, T8.3). Parsing and validating the verified body (T8.2). A provider registry and the 404
for an unknown provider (T8.1). Rate limiting and `trustProxy` (T0b.3, T0b.6). The Flutterwave
schemes. Reading secrets from the environment: `PAYSTACK_WEBHOOK_SIGNING_SECRETS` and
`PAYSTACK_SECRET_KEY` are validated in `apps/api/src/config.ts` by T8.2, in the style of that file.

### Consequences

- `pnpm-lock.yaml` changes (a new workspace package) and must be committed, because CI installs with
  `--frozen-lockfile`.
- `pnpm test` now also runs `spikes/spike-3-fastify/test` (53 tests, no database), so CI covers it
  with no workflow change.
- Open for T8.1: `apps/api/src/problem.ts` has no entry for `WEBHOOK_SIGNATURE_INVALID` yet. The code
  is in `packages/contracts` and BACKEND_CONTRACT.md already lists it (401, "webhook only"). Add the
  entry in T8.1, the slice that first needs it, as `problem.ts` says.
- Open for T0b.14: ARCHITECTURE.md section 3 should say the webhook plugin must not use
  `fastify-plugin`. Section 10 keeps "verified against the docs" for the Paystack rows until T0b.6.

## 3B. Better Auth in Fastify (T0b.2)

### Decisions

1. **The spike has its own database and its own Prisma schema.** The placeholder auth tables in
   `packages/db` (`20261204000025_auth_placeholder`) are the db-kit stub, and the stub has no
   `createdAt` or `updatedAt` on `session`, `account` or `verification`, which the generated schema
   has (RESULT.md lists every difference). Replacing the placeholder is T0b.3, so 3B changes nothing
   in `packages/db`, its migrations or `db-kit`. The spike generates its own client into
   `spikes/spike-3-fastify/src/generated/prisma` (gitignored, rebuilt by `pnpm install`, like
   `packages/db`) and never imports `@parity/db`.
2. **The database is a throwaway, `recon_spike3`, reached with the superuser login.** The tests
   create tables, and the throwaway database is the one place that is acceptable. Because they also
   DROP tables, `parseSpikeDatabaseUrl` refuses any URL whose database is not exactly `recon_spike3`,
   before a connection is opened, and no error it returns contains the URL.
3. **The schema comes from Better Auth's generator, the SQL is written by hand.** `prisma/schema.prisma`
   is the output of `auth@1.7.30 generate`. `sql/schema.sql` is written from it in the form Prisma
   prints, because the schema engine could not run where it was written. The check is `prisma
   migrate diff --exit-code` after the tests (docs/SETUP.md). Until it has exited 0, the SQL is
   unverified. (3C removed `sql/schema.sql`: the tests now build their tables from the project's
   migrations, so the hand-written copy no longer exists. Decision 1 of 3C.)
4. **Pins** (all exact, in the `catalog:`): `better-auth` 1.7.30 and `@better-auth/prisma-adapter`
   1.7.30, the stable line, with the Prisma pins from ADR 0003 unchanged. The adapter accepts
   `prisma ^7`. No dependency of either package has an install script, so `allowBuilds` did not change.
5. **The catch-all follows the official guide's pattern, with three changes**, each with a test:
   the URL is built from the configured origin and not from the `Host` header; every `Set-Cookie`
   is forwarded (`getSetCookie()`), where copying headers into an object keeps one; and a response
   with no body is sent empty, because `reply.send(null)` puts the text `null` in the body of a 302
   or a 204. The stale `content-length` of the parsed request is dropped, because the JSON body is
   serialised again.
6. **`GET /api/v1/me` answers named fields only** (`id`, `name`, `email`). The session object also
   holds the session token, and sending it whole would give the page's JavaScript what the `HttpOnly`
   cookie keeps from it. The 401 is the bare `{ "code": "UNAUTHENTICATED" }`, like 3A. The production
   route answers problem+json with `role` and `permissions` (T1.3).
7. **`session.cookieCache` stays off, and the tests would notice if it were on.** With it on, a signed-out
   session keeps working until the cache cookie expires. The tests send every cookie the server set,
   as a browser does; with only the session cookie they could not see the difference (RESULT.md,
   finding 3).
8. **`createAuth` is a factory that reads no environment and fails closed:** a secret under 32
   characters, or a base URL that is not a bare http(s) origin, throws at startup, and no message holds
   the secret. The only environment value the spike reads is `SPIKE_3_DATABASE_URL`.
   `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` are read by T1.1, in the style of `apps/api/src/config.ts`.
9. **The plugin is not wrapped in `fastify-plugin`**, like the webhook plugin: it owns its routes and
   decorates nothing.
10. **The database tests are `auth.db.test.ts` and skip themselves** unless `SPIKE_3_DATABASE_URL` is
    set. There is no vitest config, and vitest does not load `.env`, so `pnpm test` always skips them;
    `pnpm --filter @parity/spike-3 test:db` starts vitest through `node --env-file-if-exists`.

### Not in 3B

`role` and `isActive`, the base path, rate limiting, and whether the re-serialised JSON body is safe in
general (T0b.3). Caddy, the Next.js forwarding and cross-origin behaviour (T0b.4, answered in 3D). `Secure` cookies behind
TLS and `trustProxy` (T0b.6). Zod and problem+json on these routes (T0b.5, T1.3). The Better Auth origin
check: it did not reject a foreign `Origin` in any variant measured, and the cause was not found. Password
change, password reset and email verification (off in this configuration).

### Consequences

- `pnpm-lock.yaml` changes again and must be committed (CI installs with `--frozen-lockfile`).
  `pnpm-workspace.yaml` gains two catalog entries, `.gitignore` one line and `.env.example` one
  commented variable.
- `pnpm test` runs 73 spike tests (53 from 3A) with no database, and lists 10 more as skipped. CI does
  not run those 10: the `database` job only runs `packages/db`. Wiring them in needs a decision about
  creating `recon_spike3` in CI, which this slice does not take.
- The spike's `postinstall` runs `prisma generate`, so a fresh install builds a second Prisma client.
- Open for T0b.3 (closed in 3C): the generated tables differ from the stub, and the generated model names
  are PascalCase where the project's `schema.prisma` has lowercase ones (RESULT.md, "For T0b.3").
- Open for T0b.14: see RESULT.md, "For T0b.14 (3B)".

## 3C. Roles, base path, rate limit (T0b.3)

### Decisions

1. **The spike builds its tables from the project's migrations.** `test/db-setup.ts` runs the
   placeholder (`20261204000025`), 0003's CHECK and the new follow-up, minus the `SET ROLE` wrapper
   (the spike connects as a superuser to a database without that role). `sql/schema.sql` is deleted and
   `prisma/schema.prisma` now holds the project's four models, lowercase, as `db pull` prints them. The
   spike and the project cannot drift, and every database test proves Better Auth works against the
   migrated shape, not a copy.
2. **The follow-up migration alters in place** (`20261204000140_auth_real_tables`, project-authored,
   after the last kit migration). Dropping and recreating the tables would lose the foreign keys of 0004
   to 0013 and the grants of 0012. The placeholder is applied and pinned by the tests, so it stays. The
   kit's files are unchanged, and `migrations.test.ts` lists the new folder apart, because no kit file
   mirrors it, and checks what it must and must not contain.
3. **Three deliberate differences from the generator's output**: `timestamptz` (every other timestamp is),
   `DEFAULT now()` on `createdAt` and `updatedAt` (the db-kit suite inserts a user without `updatedAt`, and
   a plain `NOT NULL` would fail all 84 checks), and no `ON DELETE CASCADE` (users are deactivated,
   never deleted, and `recon_api` has no DELETE on `"user"`). Better Auth writes both timestamps itself,
   so the defaults are only a safety net.
4. **`role` and `isActive` are additional user fields with `input: false`, enforced by project code.**
   `authorize` (`src/access.ts`) is pure and fails closed; a `session.create.before` hook refuses
   sign-in for a deactivated user after the password check; deleting the user's sessions revokes old
   cookies. The admin plugin was measured and rejected (RESULT.md 3C, answer 1).
5. **Sign-up is switched off by an option, and users are created by an admin route.** `disableSignUp`
   blocks the public route and the server-side `signUpEmail`; the admin route uses the context's internal
   adapter. T1.1 sets the option. It is an internal API, so the test pins it for upgrades.
6. **The base path stays `/api/auth`.** It can move (tested under `/api/v1/auth`), and the plugin refuses
   to start when its path and the library's differ, but moving it buys nothing and the contract is
   unchanged.
7. **The body stays re-serialised.** The differences are limited to `-0` and overflowing numbers, which no
   endpoint in use takes; the raw-bytes alternative would give up Fastify's guards on these routes.
   Fastify's own body errors are listed for T0b.5 and T1.3 to map.
8. **Rate limiting is `@fastify/rate-limit` 11.3.0, and Better Auth's limiter is switched off.** Its
   limiter keys on `X-Forwarded-For` only, so a changed header escapes it and callers without one share a
   bucket; its 429 has the wrong shape; and it is on in production only. The project's limiter counts
   `request.ip`, answers `RATE_LIMITED` with `Retry-After`, and is registered on the catch-all only.
9. **The limiter fails closed on the path.** Only `/get-session` and `/sign-out` are relaxed; every other
   path, including an unknown one, is strict, and the path is read the way the bridge reads it, so a dot
   segment cannot hide an endpoint. The figures (5 and 60 a minute per address) are placeholders for T1.4.
10. **`/api/v1/me` now also returns `role`** (3B returned `id`, `name` and `email`). Still no token. The
    second spike route, `/api/v1/spike/admin-only`, exists only to show the role check and is not a
    contract route.
11. **The spike's database tests became six files**, run by `test:db` as `.db.test.ts`, one file at a time
    (`--no-file-parallelism`), because they share one database and each rebuilds the same tables. They still
    skip themselves unless `SPIKE_3_DATABASE_URL` is set.

### Not in 3C

The proxy: `trustProxy` set to the real address or hop count (T0b.6; tested only that `true` makes the
header count). Answered in 3F: a hop count does nothing in Fastify 5.12.8, so it is the address. More than one API process (the counters are in memory). A limit per account, a lockout, and the
real figures (T1.4). Whether `get-session` stays reachable (T1.1). Anything Prisma runs in this
environment: `migrate deploy`, `migrate diff` and the 84 checks, which only run on your machine
(docs/SETUP.md, "3C"). The Origin check from 3B (answered for one case in 3D).

### Consequences

- `pnpm-lock.yaml` changes again and must be committed. `pnpm-workspace.yaml` gains one catalog entry,
  `@fastify/rate-limit` 11.3.0 (no install script in it or its three dependencies).
- `pnpm test` runs 120 spike tests with no database (47 new) and lists 63 more as skipped (53 new). CI does
  not run those: the `database` job only runs `packages/db`. `packages/db/test/migrations.test.ts` gains
  six checks that do run in CI.
- `packages/db/prisma/schema.prisma` gains the new columns and three `@@index` lines, and no model. Prisma
  regenerates its client on `pnpm install`.
- A dev database that already ran the placeholder just gets one more migration (`pnpm db:migrate`). Rows
  are kept and the new columns are filled by their defaults.
- Open for T0b.14: the ARCHITECTURE.md changes listed in RESULT.md, "For T0b.14 (3C)".

## 3D. Single origin and Next forwarding (T0b.4)

### Decisions

1. **The Next side is its own throwaway package, `spikes/spike-3-next`.** `apps/web` has no `/me` method yet
   (T1.x adds it) and spike code is never imported by an app, so the server component that forwards the cookie
   lives beside the spike. It uses only catalog versions, nothing imports it, and the page has no tokens and no
   styling on purpose.
2. **The page forwards the `cookie` header as it arrived and nothing else**, the way `serverApi()` does
   (ADR 0011), and calls the API directly at `API_INTERNAL_URL`, not through Caddy. `fetchMe` uses
   `redirect: "manual"`, so an API redirect is reported as a state of its own and never followed, and no state
   it returns holds the cookie, so the page cannot draw it.
3. **"Rejected by the API, not just redirected by Next" is shown three ways.** An anonymous call to
   `/api/v1/me` through Caddy gets a JSON 401 from Fastify with no `Location`. The page never redirects: it
   draws the API's status and code. And a tampered cookie, which Next cannot tell from a real one, is drawn as
   rejected, so the decision is the API's. A cookie that was signed out is rejected the same way through the proxy.
4. **The live API is `src/stack-server.ts`, the only new file that reads `process.env`.** Parsing is
   `src/stack-env.ts` (pure and tested) and the app is `src/stack-app.ts`. Sign-up stays on so the test can create
   its own user. The login limiter is off, because behind Caddy every caller shares one address until T0b.6 and
   repeated runs would meet 429 for a reason that is not under test. `trustProxy` stays off.
5. **The ports leave the dev stack alone**: API 4100, Next 3100, Caddy 8081, and the proxy runs as its own
   Compose project (`-p parity-spike`). `Caddyfile` and `docker-compose.yml` are unchanged: the variables they
   already read do the work.
6. **The stack test talks only to Caddy and skips itself without `SPIKE_3D_STACK_URL`**, so `pnpm test` and CI
   need no Docker. Two probes carried over from 3B and 3C are record-only (a foreign Origin; what `request.ip`
   and the forwarding headers look like behind the proxy): they print `[3D observation]` lines and neither
   passes nor fails the stack.
7. **One observation route, `/api/v1/spike/proxy-info`.** Signed-in callers only, and it names its fields one by
   one, so a cookie can never be echoed. It is not a contract route.

### Not in 3D

Docker's own Caddy image and a Windows host: the author's run used the Caddy 2.10.0 binary on the project's
unchanged `Caddyfile` (the port edited to 8081 in a scratch copy), and the Compose file pins 2.11.9. A real
browser: the absence of a preflight, what DevTools shows for the cookie, console errors (docs/SETUP.md, "3D",
lists the steps; both were then run on your machine, 13 Dec 2026, and worked as expected). `Secure` cookies behind TLS and `trustProxy` (T0b.6, answered in 3F). `next start`, which has no `/api`
rewrite and leans on Caddy alone. The Origin check with a cookie present, and for routes other than sign-in.

### Consequences

- `pnpm-lock.yaml` changes (a new workspace package, and `tsx` for the spike) and must be committed. No version
  is newly pinned: every dependency is already in the catalog.
- `pnpm test` runs 76 more spike tests with no database (49 in `spike-3-fastify`, 27 in `spike-3-next`) and lists
  16 more as skipped (4 database, 12 stack). `test:db` is now 67 tests in seven files. CI runs neither the
  database nor the stack tests.
- `pnpm -r typecheck` now also runs `next typegen && tsc --noEmit` for `spike-3-next`.
- The Origin check from 3B has one real-server answer (RESULT.md, 3D, answer 5).
- Open for T0b.14: RESULT.md, "For T0b.14 (3D)".


## 3E. Contracts, uploads and tests (T0b.5)

Scenarios 6 and 7, and scenario 8 for both. Code: `spikes/spike-3-fastify/src/{problem-map,contract-plugin,upload-plugin,contract-app}.ts`.
Evidence: `spikes/spike-3-fastify/RESULT.md`.

### Decisions

1. **Versions, exact in the catalog** (the newest release at least 14 days old on 15 Dec 2026):
   `fastify-type-provider-zod` 7.0.0 (24 Jun 2026; peers `fastify ^5.5`, `zod >=4.1.5`,
   `@fastify/swagger >=9.5.1`, `openapi-types ^12.1.3`), `@fastify/swagger` 9.9.5 and
   `@fastify/multipart` 10.1.9 (both 16 Nov 2026), and `openapi-types` 12.1.3 (a peer the provider
   needs, so it is a direct dependency). Skipped as too new: multipart 10.1.10 (12 Dec), swagger 9.9.6
   and 9.10.0. With the existing `fastify` 5.12.8 and `zod` 4.6.7 they install as one set with a single
   copy of Zod (the provider checks `instanceof` against Zod's own classes, so two copies would break it).
2. **Zod replaces Ajv for both directions.** On the root instance, before any route:
   `setValidatorCompiler(validatorCompiler)` and `setSerializerCompiler(serializerCompiler)`. That
   closes both ADR 0006 findings: no coercion (a JSON number for `minor` is refused, through a route)
   and every failing field is reported, not the first.
3. **One problem mapper for every failure** (`problem-map.ts`), total over any thrown value, with the
   contract's `ERROR_STATUS` as the only source of status codes. It is spike-local, because spikes never
   import the app. The provider's validation errors are shaped differently from the Ajv ones that
   `apps/api/src/plugins/errors.ts` reads, so that plugin needs these changes when `apps/api` adopts the
   provider (listed in Consequences).
4. **Two contract routes, using schemas from `@parity/contracts` unchanged.**
   `POST /api/v1/spike/amounts` (body and response `MoneySchema`) and `GET /api/v1/spike/records`
   (`PaginationQuerySchema`, `pageOf(RecordRowSchema)`). The build text says one route; the GET was
   added because a query string through `.transform().pipe()` and `.default()` is the likeliest place for
   the provider and the OpenAPI conversion to disagree with the schema.
5. **A shared object schema used as a request body must be made strict at the route.**
   `MoneySchema` is a plain `z.object`, which strips unknown keys (right for a response). The request
   uses `MoneySchema.strict()`, and a stray key is then reported by its own name as `UNKNOWN_PARAMETER`.
6. **The upload route** is its own plugin, not wrapped in `fastify-plugin`, so the multipart parser exists
   only there (a test shows `POST /spike/amounts` still refuses `multipart/form-data`). The file is read
   as a stream, counted and hashed, never held. Rules, each with a test:
   - Limits, recommended defaults (BACKEND_CONTRACT names `FILE_TOO_LARGE` but gives no size): file
     25 MiB (a few hundred thousand rows of a settlement or bank export, and the file is streamed so it
     costs no memory), 1 file, 5 text fields, 1 KiB per field, and `parts` set to files plus fields. S3
     confirms the size against real files. The tests use a 1 MiB limit to stay fast, and one test covers
     the defaults.
   - The claimed type is checked when the file part ARRIVES, so a wrong file is refused before any of
     its bytes are read. Allowed: `.csv` with `text/csv`, or `.json` with `application/json` (an import is
     CSV or JSON, BACKEND_CONTRACT section 3). Name and MIME type must agree. Both are client claims; the
     import slice must still parse the content.
   - The size limit is enforced from busboy's `limit` event, which destroys the file stream with the
     problem. Checking `truncated` while iterating is not enough (Findings).
   - A text field that is too long, sent twice, or not in the schema is a field error. A second file is
     refused. All of these are `422 VALIDATION_FAILED` with a field-error `code`, so the contract's code
     table gains no entry. A missing file is `REQUIRED` at `file`.
   - Anything thrown while READING the form that is not ours or Fastify's (`FST_` code) is turned into a
     `422` "The upload could not be read." and the real error goes to the log.
   - A `413` carries `Connection: close`, so a client that is still sending is told to stop.
7. **OpenAPI.** `@fastify/swagger` is registered before the routes, as OpenAPI 3.1.0, with the provider's
   `jsonSchemaTransform`. Tests compare the generated request body with `z.toJSONSchema(schema,
   {io: "input"})`, check that `limit` is documented as the digit string it arrives as, and that every
   problem response lists the contract's own error codes. The generated document also validates as
   OpenAPI 3.1 with `@apidevtools/swagger-parser` (a one-off run, not a dependency).
8. **Scenario 8 holds for every flow except one.** Everything runs through `inject()` and no test opens a
   port, and each test asserts `server.listening` is `false`. The exception is
   `upload.loopback.test.ts`: `inject()` pushes a whole stream into the server whatever the server does, so
   it cannot show that an oversize upload stops being READ. That one test listens on `127.0.0.1` with an
   OS-chosen port. Nothing leaves the machine.

9. **A missing value is `REQUIRED`, a wrong one keeps Zod's code.** Zod has no `required` code: a missing
   value is `invalid_type` with a message ending "received undefined". BACKEND_CONTRACT section 1.1 names
   `REQUIRED` and the UI shows "Required" and "Invalid" differently, so the mapper turns that one case into
   `REQUIRED`. It reads Zod's message, which is why Zod is pinned exactly; a test fails if a new version
   words it differently. `null` and a number stay `INVALID_TYPE`.

### Findings

- **An oversize upload was read to the end before the first fix.** With a real client, the `413` arrived
  only after all 256 MiB had been sent, with or without a declared length. busboy ends the file stream
  only when the whole part has arrived and may deliver no further chunk to check `truncated` on. Using its
  `limit` event stops it: on Linux the `413` now arrives after about 4 MiB of 256 MiB (client-side
  count, which includes socket buffers), in both modes. The same applies to a wrong file type (`415`).
- **The client may not be able to read that `413`.** On the author's Windows machine the same loopback
  test failed with `read ECONNRESET`: the server stops reading and closes the connection while unread
  bytes are queued, TCP answers with a reset, and the reset can reach the client before it has read the
  response. (This is the likely cause, not confirmed beyond the symptom.) The upload is still cut short,
  so the loopback test accepts either a `413`/`415` or a reset, and checks that the server still serves a
  normal upload afterwards. The status code itself is proved by the `inject()` tests.
- **Fastify's `bodyLimit` does not apply to the multipart route.** A file of exactly 1 MiB, whose request
  body is larger than the 1 MiB default `bodyLimit`, is accepted (test "accepts a file of exactly the
  limit"), a 2 MiB file passes under the 25 MiB default, and a body declared at 64 MiB reached the handler. The multipart limits are the only bound, so
  they must be set deliberately.
- **A body that ends early was a `500`.** `@fastify/busboy` throws a plain `Error` with no code and no
  status ("Unexpected end of multipart data"). Fixed in the route (Decision 6) and tested twice.
- **`isResponseSerializationError` from the provider throws a `TypeError` on a primitive** (it reads
  `'method' in value`). The mapper checks for an object first; a test records the library behaviour.
- **The provider's errors:** `keyword` is the lowercase Zod issue code, unknown keys are in `params.keys`,
  `instancePath` is `/a/0/b` (root is `/`), and the failing part is `error.validationContext`.
- **Gap: a multipart route has no request body in OpenAPI.** `consumes: ["multipart/form-data"]` alone
  produces none, so a generated client would not know the form fields. Recorded by a test that must be
  changed when this is solved.
- **The document says errors are `application/json`; the server sends `application/problem+json`.** The
  response schema is attached per status code, and Fastify gives no per-status content type here. A client
  generated from the document may mishandle the media type of an error. Not changed.
- **The problem schema is repeated in full under every error status** (the document has an empty
  `components.schemas`). Registering `ProblemSchema` with an id would make it one `$ref`. Not changed.
- **`z.guid()` is documented as `format: "uuid"`** next to its permissive pattern. A client generated from
  the document and enforcing `format` could refuse an id Postgres accepted. Not changed here.
- **Zod has no `REQUIRED` code.** A missing field arrives as `invalid_type`. Handled by Decision 9.

### Not in 3E

The OpenAPI page (Swagger UI) and the Helmet exception that ADR 0006 expected here: 3E produces the
document only, and the page waits for the slice that serves it. A multipart body in OpenAPI. Reading,
sniffing or storing the CSV, and the real size limits (import slice). Authentication, the
`Idempotency-Key` header and rate limiting on these routes. A CI step that fails when the committed
OpenAPI is stale (ARCHITECTURE.md says it is not there yet). Moving `apps/api` to the provider. Running
the hosted CI on this change. The author's own run was a scratch install on Node 22.23.5; the
owner's run on Windows (15 Dec 2026) passed every pnpm suite, including lint.

### Consequences

- `pnpm-lock.yaml` changes (four new dependencies on the spike) and must be committed, because CI
  installs with `--frozen-lockfile`.
- `pnpm test` now also runs 79 new tests in `spikes/spike-3-fastify/test` (no database). One of them,
  `upload.loopback.test.ts`, listens on `127.0.0.1`.
- `pnpm --filter @parity/spike-3 openapi` prints the generated document.
- For the import screen: do not rely on reading a `413` for an oversize file (see the Windows finding).
  Check the size in the browser before uploading, and treat a network error during an upload as "did not
  go through, the file may be too large". A server that drains a bounded amount of the body before closing
  would make the `413` more reliable; that trade (bandwidth against a clear error) belongs to the import
  slice. Whether Caddy changes any of this is untested.
- When `apps/api` adopts the type provider, these are the changes (none made here):
  1. `plugins/errors.ts` reads `hasZodFastifySchemaValidationErrors`, takes the field code from `keyword`
     in upper case, takes unknown keys from `params.keys`, and the part from `validationContext`.
  2. `field-errors.ts` keeps its notation; its input becomes the provider's items.
  3. Request schemas that reuse a response object schema are made `.strict()` at the route.
  4. The mapper guards `isResponseSerializationError` and maps `413`, `415` and the multipart `FST_`
     codes as in `problem-map.ts`, and sends `Connection: close` on `413`.

  Update, T0b.15 (22 Dec 2026): all four are made. Two things were not on the list. An access check
  must be an `onRequest` hook, because route schemas are validated before `preHandler`. And the
  `REQUIRED` code (Decision 9) is derived from Zod's message in `apps/api/src/field-errors.ts`.
- Decided 15 Dec 2026: the upload field-error codes `TOO_MANY_FILES`, `TOO_MANY_FIELDS`, `FIELD_TOO_LONG`
  and `DUPLICATE_FIELD` are now in BACKEND_CONTRACT section 1.1, with `REQUIRED` for a missing value
  (Decision 9); the upload size default is 25 MiB, to be confirmed in S3 (Decision 6).
- Decided 15 Dec 2026: `apps/api` moves to the provider in T0b.15 (2.5h, added to BUILD_PLAN with the
  totals updated). S1 depends on all of S0b, so every route from S1 on starts on the provider.

## 3F. Proxy details and real signed fixtures (T0b.6)

Scenario 9 (the login limit behind Caddy, `Secure` cookies behind TLS) and scenario 10 (real signed webhooks) both
passed on 16 Dec 2026: `test:proxy` 6 of 6 and `real-fixtures.test.ts` 46 of 46 on the owner's machine, over five
captures from the Paystack and Flutterwave test modes. Scenario 9 was first built and run in scratch against a real
Caddy 2.11.9 binary on 15 Dec 2026. The evidence is in `RESULT.md` (3F). The test secrets that signed the committed
captures were revoked or rotated in the dashboards afterwards.

### Decisions

1. **The proxy is named by its ADDRESS, and a hop count is refused.** `parseTrustProxy` (`trust-proxy.ts`, a pure
   function) takes `off`, or a comma-separated list of addresses and CIDR ranges. It refuses `true`, `*`, a
   `/0`, any range wider than a `/8` (IPv4) or `/7` (IPv6, the widest private one), and a bare number. The number
   is the surprise: in Fastify 5.12.8 `trustProxy: 1` is turned into "trust no one" (`lib/request.js`,
   `getTrustProxyFn`, because a count cannot validate the immediate peer), and the typings no longer list a number.
   It behaves exactly like `off`, and every caller behind Caddy would still share one address. A test pins this,
   so a Fastify upgrade that changes it is noticed. With the address named, a caller that reaches the API
   directly is just a caller whatever `X-Forwarded-For` it sends, which a hop count could never have given.
2. **The stack app takes the proxy and the limiter as options, both off by default.** `SPIKE_3F_TRUST_PROXY` and
   `SPIKE_3F_LOGIN_LIMIT` are read by `stack-env.ts` (pure, tested), so the 3D stack and its test are unchanged
   unless asked. `proxy-info` gains `peer` (the connecting address whatever `trustProxy` says) and `trustProxy`
   (`off` or `named`, never the addresses), so the live test can tell a mis-started API from a wrong answer.
3. **The limiter is the 3C one, unchanged.** Same placeholder figures (5 a minute strict). 3F only shows it counts
   the right address behind a named proxy. The figures are still T1.4's.
4. **`createAuth` gains `secureCookies`, and `sessionCookieName(secure)` is exported.** Measured with the library's
   own memory adapter: the session cookie is `Secure` if and only if the base URL is `https://`.
   `X-Forwarded-Proto` is ignored, and so is `NODE_ENV=production`. Behind TLS termination the API receives plain
   http from the proxy, so a base URL mistyped as `http://` in production would give a cookie that is not
   `Secure`, with no error. `secureCookies: true` (the library's `advanced.useSecureCookies`) forces it. And a
   `Secure` cookie is **renamed**: `__Secure-better-auth.session_token`. Anything that reads the session cookie by
   name must use `sessionCookieName`, and a request that sends the same value under the old name is signed out.
5. **TLS is measured with a second, spike-local Caddy.** `proxy/Caddyfile.tls` and `proxy/compose.tls.yml` (its own
   Compose project, port 8443, `tls internal`, `skip_install_trust`) leave the project's `docker-compose.yml` and
   `Caddyfile` as T0.13 left them, apart from one comment in the `Caddyfile` that said TLS was T0b.6's. The hosted
   proxy is T0b.13's decision. The live test (`proxy.stack.test.ts`, `test:proxy`) reaches Caddy through `node:https`
   with the local CA passed per request (`tls-fetch.ts`). `NODE_EXTRA_CA_CERTS` was rejected: Node reads it at
   start-up, which is too early for a `.env` file and no help inside a test worker. No new dependency.
6. **`test:stack` now runs only the 3D file** (`stack.stack.test.ts`), and `test:proxy` runs the 3F one. Both
   stacks cannot be up at once with different settings, so one command must not try both.
7. **The capture endpoint is `node:http` and nothing else** (`capture-server.ts`). A framework would parse the
   body, and this exists to keep the bytes the provider signed. It is reachable from the internet while a tunnel
   is up and it writes files, so: the path carries a secret token (`/capture/<provider>/<token>`, constant-time
   compared, a wrong one is 404); 1 MiB per body (413, declared or streamed); 200 captures in the folder (503);
   file names come from the provider, the time and a counter and never from the request; it listens on
   `127.0.0.1` only; and its log has header names and sizes, never a body, a signature or the token.
8. **A capture is two files.** `<name>.body` is the exact bytes; `<name>.meta` is JSON with the provider, the arrival
   time, the headers (never `cookie` or `authorization`), the size and the SHA-256. The extension is `.meta`, not
   `.json`, so Prettier never rewrites it. `.gitattributes` in the fixtures folder stops git converting line endings,
   and the loader compares every body with its hash and says so if it changed, because a changed byte makes the
   signature fail for a reason that has nothing to do with the scheme.
9. **The real signing secrets are committed, on purpose, and then made dead.** The verification test has to run in
   CI, so `secrets.json` sits beside the captures. It may hold only the Paystack `whsec_` signing secrets and the
   Flutterwave secret hash, which verify webhooks and nothing else; the loader refuses an `sk_` value. You revoke or
   rotate each one in its dashboard after capturing. The deprecated `X-Paystack-Signature` is signed with the API
   secret key, which must never be committed, so that header is checked only when `SPIKE_3F_PAYSTACK_SECRET_KEY` is
   in your own `.env`.
10. **The Flutterwave verifier is built here** (`flutterwave-signature.ts`, pure, like the Paystack one): v4 is the
    Base64 HMAC-SHA256 of the raw body, v3 is the static `verif-hash`; an invalid v4 header never falls through to
    v3; a blank secret never matches; a static compare hashes both sides first, so length does not leak. A
    separate `probeFlutterwaveSignature` reports which of three readings a real header matches (Base64 HMAC, hex
    HMAC, the secret itself). It is a measurement and never accepts anything. The real capture settles the
    documentation conflict; if it matches anything but the Base64 HMAC, the verifier is what changes.
11. **The checks over captures are written once and run twice.** `real-fixture-suite.ts` runs over the real folder
    (`real-fixtures.test.ts`, which skips itself until captures exist) and over captures this repo makes itself,
    sent through the real endpoint (`real-fixtures.synthetic.test.ts`). The second proves the endpoint keeps bytes
    (CRLF and `1.50` included) and that the checks pass on well-formed data. It proves nothing about what a provider
    sends. `SPIKE_3F_OBSERVE=1` prints the `[3F observation]` lines RESULT.md records; otherwise the suite is quiet.
12. **Once any capture exists, the suite insists on all of them:** a Paystack delivery with `Paystack-Signature`, one
    with two `v1` entries (a rotation overlap), one event delivered twice, and a Flutterwave delivery with
    `flutterwave-signature`. Commit the folder only when it is complete.

### What the real captures settled

- **Paystack**: `t.` plus the raw body, with the whole `whsec_` secret as key, verifies on real deliveries, including a rotation
  overlap (two `v1` entries, either secret enough). A resend repeats the bytes and re-signs, so SHA-256 of the raw body
  absorbs it. The body was already compact JSON, so a real body has not yet shown the re-serialising hazard.
- **Flutterwave v4 is a Base64 HMAC-SHA256 of the raw body**, not the static secret. v3 `verif-hash` is static. The verifier
  from decision 10 was right as written.
- **Surprises**: v4 deliveries go through Svix and carry `svix-*` headers; the v4 body timestamp can be slightly in the
  future; Paystack still sends the deprecated header; `webhook_id` may identify the webhook and not the event.

### Not in 3F

Anything the captures do not cover: a delivery retried after a failure, a Flutterwave resend, events other than a successful
charge, the values and behaviour of the `svix-*` headers, and whether `webhook_id` changes per event. The deprecated Paystack
header verifying (it needs the API secret key in the owner's `.env`, and it is unreported). The real address of a person on
the internet behind the hosted proxy. A real browser keeping a `Secure` cookie from a page with an untrusted certificate. ESLint
(no config in the repository snapshot). The hosted pipeline, which is T0b.13's.

### Consequences

- No new dependency and no lockfile change. `pnpm test` runs 182 more tests with no database and no Docker (the
  endpoint, the parser, the verifiers, the cookie measurements, 58 over synthetic captures, 11 in the two
  changed files), plus 46 over the committed real captures, and lists the 6 proxy tests as skipped.
- `test:stack` is narrower (decision 6), `test:proxy` and `capture:serve` are new scripts.
- For T1.1 and later: set `TRUST_PROXY` to the proxy's address and never a number or `true`; pass
  `secureCookies: true` in production; read the session cookie through `sessionCookieName`, not a literal; keep the
  API reachable only through the proxy. A test or log filter that matches `better-auth.session_token` will not see
  the cookie behind TLS.
- For T8.1 and T8.2: `flutterwave-signature.ts` is the starting point for the Flutterwave verifier, and the real
  fixtures are what their tests should run against. Paystack's dedupe key can stay SHA-256 of the raw body. Flutterwave's is
  open: capture a second v4 event, see whether `webhook_id` changes, and look at `svix-id` before choosing. An event-age check
  must tolerate a body timestamp slightly in the future.
- Open for T0b.14: RESULT.md, "For T0b.14 (3F)".
