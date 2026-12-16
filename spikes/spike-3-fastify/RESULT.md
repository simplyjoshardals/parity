# Spike 3: Fastify API, raw-body webhooks and cross-process auth

Spike definition: `docs/ARCHITECTURE.md` section 9, "Spike 3". Decisions: `docs/adr/0016-spike-3-fastify.md`.
Spike code is evidence. It is never imported by an app (`docs/BUILD_PLAN.md`, section 10).

| Part | Task  | Scenarios | Status                   |
| ---- | ----- | --------- | ------------------------ |
| 3A   | T0b.1 | 1, 2      | **Passed** (11 Dec 2026) |
| 3B   | T0b.2 | 3 (core)  | **Passed** (12 Dec 2026) |
| 3C   | T0b.3 | 3 (rest)  | **Passed** (12 Dec 2026)   |
| 3D   | T0b.4 | 4, 5      | **Passed** (13 Dec 2026) |
| 3E   | T0b.5 | 6, 7, 8   | **Passed** (15 Dec 2026) |
| 3F   | T0b.6 | 9, 10     | **Passed** (16 Dec 2026) |

## Versions in use (3A)

From the `catalog:` block of `pnpm-workspace.yaml`, all exact: `fastify` 5.12.8, `fastify-plugin` 6.0.1
(test only, for the negative control), `vitest` 5.1.2, `typescript` 6.0.3, `@types/node` 24.19.4.
3A adds no new dependency. Node's own `node:crypto` does the HMAC.

The author's check ran on Node 22.23.5 in a scratch install with exactly these versions. The repo
requires Node 24 or newer (`engines`), so CI and your machine are the first run on the real Node.

## 3A. Raw-body HMAC (T0b.1)

**Question.** Can a Fastify plugin with its own `Buffer` content-type parser verify Paystack's
signature over the exact bytes, while every other route keeps normal JSON parsing, and absorb a
duplicate delivery?

**Result.** Yes. Scenarios 1 and 2 pass as `inject()` tests: 53 tests in two files, no network, no
database. Run them with `pnpm test` (see `docs/SETUP.md`, "Spike 3").

### What each line of the task's Build text maps to

| Build text                                      | Test (file)                                                                                             |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Valid passes                                    | "accepts a valid signature, answers 200 {} and stores the event once" (inject)                          |
| One changed byte fails                          | "rejects one changed byte" (inject); "fails when one byte of the body changes" (verifier)               |
| A timestamp outside 300 seconds fails           | 300 s passes and 301 s fails, in both directions (verifier and inject)                                  |
| Two `v1` entries are accepted if either matches | first only, second only, neither, and a two-secret rotation (verifier and inject)                       |
| A re-serialized body mismatches                 | "rejects a re-serialised body, and shows why hashing parsed JSON is wrong" (inject)                     |
| Other routes still parse JSON                   | "keeps parsing JSON on every other route, whatever the registration order" (inject)                     |
| Oversize bodies are rejected                    | 413 before the signature check, while streaming without Content-Length, and the exact boundary (inject) |
| Duplicates return 200                           | Scenario 2: same body twice, a resend with a new `t`, two at the same moment (inject)                   |
| Deprecated `X-Paystack-Signature` fallback      | Used only when `Paystack-Signature` is absent (verifier and inject)                                     |

### Findings

1. **The scoped parser works, and the `fastify-plugin` wrapper is what breaks it.** Without `fp`,
   the plugin gets its own context: its `Buffer` parser exists only for its routes. With `fp`,
   `/echo` received raw bytes instead of a parsed object. This is the opposite of `errors.ts` and
   `helmet.ts`, which need `fp`, so it is the likeliest way for T8.1 to go wrong. The negative
   control test keeps the proof.
2. **A re-serialized body is a different byte string.** For the test fixture, `JSON.parse` then
   `JSON.stringify` changes the spacing, turns `1.50` into `1.5` and turns `\u00e9` into `é`. A
   verifier that hashes the re-serialized object gets a different MAC and rejects every real delivery.
3. **The signature covers `t`.** Editing `t` in the header, with the body untouched, fails with
   `no_match`, so a captured delivery cannot be given a fresh timestamp.
4. **The tolerance is inclusive and two-sided.** Exactly 300 seconds from the server clock passes,
   301 fails, for an old `t` and for one in the future.
5. **Fastify behaviour measured on 5.12.8.**
   - `application/json` with a charset parameter, or in another case, reaches the parser. Lookalikes
     (`application/vnd.api+json`, `application/jsonx`) get 415.
   - An oversize body gets `statusCode` 413 with code `FST_ERR_CTP_BODY_TOO_LARGE`, which `mapError`
     in `apps/api` already turns into `FILE_TOO_LARGE`. The limit also holds when there is no
     `Content-Length` header (a chunked stream).
   - A POST with no body and no content type reaches the handler with `request.body` undefined.
     The plugin verifies an empty body, which fails, so the answer is 401.
   - Adding an `application/json` parser inside the child context did not throw, with or without
     `removeAllContentTypeParsers()`. The removal is still used, because it also drops the inherited
     `text/plain` parser (which ADR 0006 measured as accepted by default), so other content types
     get 415 before the handler.
6. **The same bytes arrive on a resend only if Paystack resends the same bytes.** Scenario 2 passes
   with a body-hash key, but that is a placeholder (below).

### What 3A does not prove

- **No real capture yet.** Every signature in the tests is computed by the test, from the algorithm
  in the docs. That the algorithm matches Paystack's real output (the `t.` construction, the `whsec_`
  prefix in the key, the `kid` format, the exact `Content-Type` and whether a resend has identical
  bytes) is T0b.6, with byte-exact fixtures. Until then ARCHITECTURE.md section 10 stays "Verified
  against the docs", not "verified on a capture".
- **The dedupe key is a placeholder** (SHA-256 of the raw bytes). Paystack documents no delivery id.
  T0b.6 reads the real payloads and T8.2 chooses the key.
- **The store is in memory.** The guarantee in the concurrency test comes from there being no `await`
  between the check and the insert. With a database it comes from a unique index and
  `ON CONFLICT DO NOTHING` in the same transaction as the enqueue (T8.3, Spike 2).
- **The verified body is not parsed or validated.** A validly signed body that is not JSON is stored.
  T8.2 and T8.3 parse after verification and must answer that case.
- **The 256 KiB body limit is a spike default**, not a measured figure. T8.1 sets the real one from
  the payload sizes seen in T0b.6.
- **The response bodies are not problem+json.** The spike has its own bare app. T8.1 throws
  `ProblemError("WEBHOOK_SIGNATURE_INVALID")` through the real error handler, which needs an entry
  for that code in `apps/api/src/problem.ts` (the code is already in `packages/contracts`).
- **Rate limiting and `trustProxy`** are T0b.3 and T0b.6. Until then an unsigned caller can make the
  server buffer up to the body limit per request.

### For T0b.14 (fold results into the docs)

- ARCHITECTURE.md section 3 (webhook endpoint): add that the plugin must not be wrapped in
  `fastify-plugin`.
- ARCHITECTURE.md section 10: keep the Paystack signature rows as they are until T0b.6.
- BUILD_PLAN T8.1: "scoped raw-body parser from the spike" means `spikes/spike-3-fastify/src/`
  (`paystack-signature.ts` and `webhook-plugin.ts`), copied into `apps/api`, not imported.

## 3B. Better Auth in Fastify (T0b.2)

**Question.** Can Better Auth be mounted in Fastify with the catch-all pattern and the Prisma 7
adapter, so that a user signs in, receives an `HttpOnly`, `SameSite=Lax` cookie, reaches a protected
route through `auth.api.getSession`, and loses the session on the server at logout?

**Result.** Yes. Scenario 3 (core) passes: 10 tests on a real Postgres through the real Prisma
adapter, plus 20 tests with no database for the bridge, the startup checks and the URL validator.
Run them with `pnpm --filter @parity/spike-3 test:db` and `pnpm test` (see `docs/SETUP.md`, "Spike 3").

### Versions in use (3B)

New in the `catalog:`, exact: `better-auth` 1.7.30 (latest stable on npm on 12 Dec 2026) and
`@better-auth/prisma-adapter` 1.7.30. Installed with them, not pinned by us: `@better-auth/core`
1.7.30, `@better-auth/utils` 0.5.2, `better-call` 1.4.6, `jose` 6.3.1, `kysely` 0.29.9. Unchanged:
`@prisma/client` and `@prisma/adapter-pg` 7.10.1 (the adapter accepts `prisma ^5 || ^6 || ^7`),
`fastify` 5.12.8, `vitest` 5.1.2, `typescript` 6.0.3. Schema generator: `auth` 1.7.30, run with
`pnpm dlx`, not installed. The author's check ran on Node 22.23.5 and PostgreSQL 16.16 in a scratch
install. The repo requires Node 24, and Compose runs PostgreSQL 17, so your machine is the first run
on both. The Prisma schema engine could not be downloaded there, so `prisma generate` ran with a stub
engine binary (it does not use the engine) and `prisma migrate diff` did not run at all.

### What each line of the task's Build and Done-when text maps to

| Text                                          | Test (file `test/auth.db.test.ts` unless noted)                                          |
| --------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Catch-all pattern, Prisma 7 adapter           | "signs up, and the account is stored with a hashed password"; every other test uses it   |
| Sign in, get the cookie                       | "signs in through the catch-all and sets an HttpOnly, SameSite=Lax session cookie"        |
| Protected route through `auth.api.getSession` | no cookie gives 401; with the cookie `/api/v1/me` returns `id`, `name`, `email` only      |
| Logout invalidates server-side                | row deleted, and the OLD cookie replayed after sign-out gives 401; only that session ends |
| Exact versions recorded                       | the section above                                                                        |
| (beyond the task) refusals                    | wrong password, unknown email, tampered cookie, bare token, expired row: all 401          |

### Findings

1. **The shortest form of the guide's handler has two faults, and the bridge fixes them.** The guide
   sends `null` for a response with no body, and Fastify then writes the text `null` into a 302 or a
   204 (measured in `fetch-bridge.test.ts`). And a `Response` can carry several `Set-Cookie` headers,
   which copying headers into an object cannot keep. The bridge forwards all of them (tested with
   three) and sends an empty body when there is none. It also builds the request URL from the
   configured origin and not from the `Host` header, which the caller controls.
2. **What a real sign-in sets.** One cookie: `better-auth.session_token=<token>.<signature>`, URL-encoded,
   `Max-Age=604800`, `Path=/`, `HttpOnly`, `SameSite=Lax`, no `Domain`, and no `Secure` on an `http`
   base URL. Behind TLS it must be `Secure`: that is T0b.6. The bare token without the signature is
   refused (tested), so a leaked database row alone is not a login.
3. **Logout is server-side only while the cookie cache is off.** Mutation test: with
   `session.cookieCache` enabled (`maxAge` 300), three tests fail (logout, logout of one of two
   sessions, expired row), because a signed-out or expired session keeps working while the cache
   cookie is valid. The tests therefore
   send every cookie the server set, as a browser does. A first version that sent only the session
   cookie passed with the cache on, which is why this was checked at all. The cache stays off.
4. **The session token is readable by the page.** `GET /api/auth/get-session` and the sign-in response
   both carry the raw token in the JSON body, although the cookie is `HttpOnly`. The token alone is not
   accepted (finding 2), so this is not a login by itself, but it is what `HttpOnly` was meant to
   prevent. `/api/v1/me` returns named fields only for that reason. Whether to hide `get-session`
   or strip the token is a decision for T1.1.
5. **A wrong password and an unknown email give the same answer** (status 401, code
   `INVALID_EMAIL_OR_PASSWORD`). Response timing was not measured. The server log tells them apart.
6. **Fastify refuses a form-encoded body with 415** before Better Auth sees it. The Better Auth
   client sends JSON, and no endpoint used here takes a form body.
7. **`@better-auth/cli` is the wrong generator for this version.** It is still 1.4.21 and depends on
   `better-auth` 1.4.21. The one that matches 1.7.30 is the `auth` package (bin `auth`). It kept the
   `generator` and `datasource` blocks of an existing schema file and rewrote the models, and it
   needs a config file that exports `auth` (`src/auth-cli-config.ts`, never imported by the app).
8. **Installing added no install scripts.** pnpm 12.26.0 asked for no `allowBuilds` decision.

### What 3B does not prove

- **The Origin check.** A POST with `Origin: http://evil.example` (with and without a cookie, with and
  without `Sec-Fetch-*` headers, under `NODE_ENV` test, development and production; the
  `Sec-Fetch-*` variants under test only) was accepted by sign-in and sign-out. The cause was not found, and it may be the bridge, the configuration or the
  library. Do not rely on it until T0b.4. The session cookie is `SameSite=Lax`, which already keeps it
  off a cross-site POST in a browser. (3D, answer 5: through a real server the same sign-in is refused with
  403 `INVALID_ORIGIN`. Why `inject()` accepted it is still not explained.)
- **`sql/schema.sql` equals the generated schema.** It was written by hand in the form Prisma prints.
  (3C removed the file: the tests now build their tables from the project's migrations, so there is
  no second copy to drift. The `migrate diff` check in `docs/SETUP.md` still applies.)
- **A real HTTP server.** Everything uses `inject()`. No port, no Caddy, no browser (T0b.4; answered in 3D, except the browser).
- **Node 24 and PostgreSQL 17**, and anything under load: two sign-ins at once, a burst of failures.
- **Roles, `isActive`, the base path, rate limiting** (answered in 3C), **`Secure` cookies and
  `trustProxy`** (T0b.6). **Password change and reset**, and email verification, which is off, so an unverified user
  can sign in.
- **The re-serialised body.** The catch-all gives `auth.handler` `JSON.stringify` of the parsed body.
  It works for these endpoints (key order and spacing do not matter to them). Whether it is safe for
  every endpoint was T0b.3's question (answered in 3C).

### For T0b.3 (answered in 3C, which supersedes this section)

The generated tables against the db-kit stub in the placeholder migration (the stub's `user` also has
`role` and `isActive`, which the generator does not produce until they are declared as additional
fields):

| Table          | Generated, missing from the stub                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------ |
| `user`         | nothing. `role` (migration 0003's CHECK needs it) and `isActive` are in the stub only                              |
| `session`      | `createdAt`, `updatedAt`, `ipAddress`, `userAgent`; an index on `userId`                                           |
| `account`      | `accessToken`, `refreshToken`, `idToken`, `accessTokenExpiresAt`, `refreshTokenExpiresAt`, `scope`, `createdAt`, `updatedAt`; an index on `userId` |
| `verification` | `createdAt`, `updatedAt`; an index on `identifier`                                                                 |

Other differences: the generated schema maps `DateTime` to `timestamp(3)` without a time zone (the
stub uses `timestamptz`) unless `@db.Timestamptz` is added; the foreign keys are `ON DELETE CASCADE`
(the stub has none); `updatedAt` has no database default (Prisma sets it); and the generated models
are PascalCase with `@@map` (`User` is table `user`), where the project's `schema.prisma` has
lowercase models. Against the stub, Better Auth's inserts into `session`, `account` and `verification`
have no column to write the new fields to. `spikes/spike-3-fastify/prisma/schema.prisma` and
`sql/schema.sql` are the reference.

### For T0b.14 (3B)

- ARCHITECTURE.md section 3.4: the pin is Better Auth 1.7.30 with `@better-auth/prisma-adapter` 1.7.30;
  the schema generator is the `auth` package; `session.cookieCache` must stay off or logout stops
  being server-side; `get-session` and the sign-in response expose the session token (finding 4);
  `/api/v1/me` must not return the session object.
- ARCHITECTURE.md section 10: "Better Auth with Fastify" and "Better Auth with Prisma" can move from
  "Verified" against the docs to verified by the 3B tests, with the two faults in finding 1 noted.
  "Better Auth roles, base path, rate limits" stays "Unverified" until T0b.3.
- BACKEND_CONTRACT.md: the `/api/auth/*` row lists sign-in, sign-out and password change. The library
  also serves `GET /api/auth/get-session`, and T1.1 should decide whether it stays reachable.
- BUILD_PLAN T1.1: copy `src/fetch-bridge.ts` and `src/auth-plugin.ts` into `apps/api`, not import them.

## 3C. Roles, base path, rate limit (T0b.3)

**Questions.** How to store and enforce `role` and `isActive`. Whether the base path can move. How the
body reaches `auth.handler` after Fastify parsed it. Better Auth's rate limiting against
`@fastify/rate-limit`. How the generated columns compare with the db-kit stub. And the migration that
replaces the placeholder.

**Result.** Each is answered by a test, and the migration is written. Confirmed on your machine
(12 Dec 2026): `pnpm --filter @parity/spike-3 test:db` (63 passed, one file at a time), `pnpm db:migrate`,
both `migrate diff` commands (No difference detected) and `pnpm db:suite` (84 passed). In the author's scratch install
(Node 22.23.5, PostgreSQL 16.16): 47 new tests with no database (`access`, `rate-limit`, `base-path`,
`body-reserialisation`) and 53 new database tests (`auth.roles`, `auth.limits`, `auth.body`,
`auth.basepath`, `auth.tables`), all passing, with every key test also checked to fail when the code it
guards is broken. Not run by the author, because the tools could not run there: `prisma migrate
deploy`, `prisma migrate diff`, `pnpm db:suite` (84 passed, since confirmed by you), Node 24, PostgreSQL 17, and the existing
`packages/db` tests that need files outside the snapshot (see "What 3C does not prove").

### Versions (3C)

One new pin: `@fastify/rate-limit` **11.3.0** (published 20 Nov 2026, 22 days before use, over the 14
day rule). Its dependencies resolved to `@lukeed/ms` 2.0.2, `ip-address` 10.7.7 and `toad-cache` 3.7.4,
and none of the four has an install script. Everything else is unchanged. The scratch install used
npm, which resolved `better-call` to 1.4.9 where 3B recorded 1.4.6 under pnpm: your lockfile decides,
and no test depends on it.

### Answers

**1. Storing and enforcing `role` and `isActive`.** Both are ordinary additional user fields
(`user.additionalFields`, `input: false`), stored in the columns the stub already had, under
migration 0003's CHECK. They are enforced by the project's own code, in three places:

| Where | What | Test |
| --- | --- | --- |
| Sign-in | a `session.create.before` database hook refuses a deactivated user with 403 `ACCOUNT_DEACTIVATED`. It runs after the password check, so a wrong password or an unknown email still answers 401 | `auth.roles`, "sign-in with the right password is refused" and "a wrong password" |
| Every request | `authorize(session, minimum)` (`src/access.ts`) reads `isActive` and `role` from the session's user: no session is 401, `isActive` not exactly `true` is 403 `ACCOUNT_DEACTIVATED`, a role below the minimum is 403 `FORBIDDEN`. It fails closed on a missing or malformed value | `access.test.ts`, `auth.roles` |
| Deactivation | deleting the user's `session` rows (the API login may: DELETE on `session`) turns an old cookie into a 401 | `auth.roles` |

Measured facts behind it:

- **Better Auth does not stop a deactivated user.** Without the hook, sign-in worked, and an old
  cookie still returned the session with `isActive: false`. The per-request check is what produces
  the 403, and it only works while `session.cookieCache` stays off (3B, finding 3).
- **`input: false` protects the value but not always loudly.** Sign-up ignores `role` and `isActive` in
  the body. `update-user` refuses a truthy value with 400 `FIELD_NOT_ALLOWED`, but drops a falsy
  `isActive: false` silently (400 `No fields to update` alone, 200 next to an allowed field). The
  stored value never changed in any case.
- **The admin plugin was rejected.** The generator, run with `admin()`, adds `role String?` (nullable,
  no default), `banned Boolean? @default(false)`, `banReason`, `banExpires` to `user` and
  `impersonatedBy` to `session`. That is a second off-switch beside `isActive`, a nullable role beside a
  NOT NULL CHECKed one, and its default roles are not the project's three.
- **`disableSignUp: true` also blocks the server-side `auth.api.signUpEmail`.** An admin creates users
  with `auth.$context.internalAdapter.createUser(user, { method: "admin" })`, `linkAccount` and
  `$context.password.hash` (tested, with a role). That is the library's internal adapter, not a
  documented API, and `createUser`'s second argument is new in 1.7: the test pins it, and T1.x should
  re-check it on any upgrade.
- **`get-session` returns `role` and `isActive`** to the browser. Harmless for the user's own, but it
  adds weight to the open question of whether that route stays reachable (3B, "For T0b.14").

**2. The base path can move.** `basePath: "/api/v1/auth"` with the catch-all mounted there signs up,
signs in, reads the session and signs out. The cookie's `Path` stays `/`, so `/api/v1/me` still gets it.
The old path answers 404 from Fastify. The plugin refuses to start when its path differs from the one
Better Auth was created with (without that, every request gets a 404 that looks like a routing bug).
`baseURL` stays a bare origin. **Recommendation: do not move it.** The contract says `/api/auth/*`,
Caddy's `/api/*` rule covers both, and moving buys nothing. The contract is unchanged.

**3. The body.** The bridge gives `auth.handler` `JSON.stringify(request.body)`.

- What it changes (`body-reserialisation.test.ts`): whitespace, escapes (`\u00e9` becomes the
  character), `1.50` becomes `1.5`, duplicate keys keep the last (as Better Auth's own parse would), key
  order is kept. Only two things change the parsed value: `-0` loses its sign and a number that
  overflows (`1e400`) becomes `null`. No field of the endpoints in use is a number.
- What never arrives (`auth.body`): Fastify answers first, in Fastify's shape, not problem+json: an
  empty body with a JSON content type (400 `FST_ERR_CTP_EMPTY_JSON_BODY`), invalid JSON, a `__proto__`
  key (both 400 `FST_ERR_CTP_INVALID_JSON_BODY`), a form-encoded body (415, which Better Auth would
  accept), and a body over 1 MiB (413). T0b.5 and T1.3 map these to the contract's codes. The
  contract says invalid JSON is 422 `VALIDATION_FAILED`; today it is Fastify's 400.
- **Decision: keep re-serialising.** The alternative (a scoped `Buffer` parser that hands the exact
  bytes through) was not built. It would give up Fastify's prototype-poisoning guard and size limit
  on these routes to fix a difference no endpoint in use is exposed to.

**4. Rate limiting: `@fastify/rate-limit`, with Better Auth's own limiter off.** Measured faults of
Better Auth's limiter behind the bridge (`auth.limits`, part 1):

- It keys on `X-Forwarded-For` only, because the bridge never gives it the socket address. Changing
  that header escaped a limit of 3 (eight failures, all 401), and callers with no header shared one
  bucket whatever their address.
- It answers `{ "message": "Too many requests. Please try again later." }` with `X-Retry-After`, not
  the contract's `RATE_LIMITED` with `Retry-After`.
- Its default is on in production and off elsewhere (one-off run with `NODE_ENV=production`: three
  sign-ins, then 429). `createAuth` therefore sets it off explicitly, so production does not run two.

The project's limiter (`src/rate-limit.ts`, registered on the catch-all only):

- Counts `request.ip`, which follows `trustProxy` and nothing else. With it off, a rotating
  `X-Forwarded-For` does not escape (`rate-limit.test.ts`, `auth.limits` part 2). **With
  `trustProxy: true` it does escape** (tested, to document it): T0b.6 must name the proxy, not trust
  everyone.
- Answers 429 `{ code: "RATE_LIMITED", retryAfterSeconds }` with a `Retry-After` header.
- **Fails closed on the path.** One catch-all serves every endpoint, so only `/get-session` and
  `/sign-out` get the relaxed rule and everything else, including an endpoint nobody listed, gets the
  strict one. The path is read as the bridge reads it, because `/api/auth/./sign-in/email` reaches
  sign-in (measured). A trailing slash, a double slash, `%65mail` and `Sign-In` all got 404 from the
  library, so they are not bypasses.
- Strict endpoints share one budget per address, and a successful sign-in counts too (tested as a
  trade-off). The figures (5 and 60 per minute) are placeholders: T1.4 sets them.

**5. Generated columns against the stub.** The generator, with `role` and `isActive` declared,
prints exactly the 9, 8, 13 and 6 columns that `auth.tables.db.test.ts` lists for `user`, `session`,
`account` and `verification`; the only change from 3B's output is `role String @default("VIEWER")` and
`isActive Boolean @default(true)`. Against the stub, `user` has nothing missing. The differences are
those listed under "For T0b.3" above (`session`, `account`, `verification` lack the columns there, plus
timestamp type, cascade and PascalCase).

### The migration

`packages/db/prisma/migrations/20261204000140_auth_real_tables` alters the placeholder tables in place,
after every kit migration. It must not drop and recreate them (0004 to 0013 hold foreign keys to
`"user"(id)`, and 0012 the grants). It is Better Auth's generated schema with three deliberate
differences: `timestamptz` instead of `timestamp(3)`, `DEFAULT now()` kept on `updatedAt` (the db-kit
suite inserts a user without it, and a plain `NOT NULL` would fail all 84), and no `ON DELETE CASCADE`
(users are deactivated, never deleted; the other foreign keys in DATA_MODEL.md are RESTRICT; `recon_api`
has no DELETE on `"user"`). The placeholder migration is left untouched, because it is applied and the tests pin its
content. The spike's tests now build their tables from the placeholder, 0003 and this migration, so
the spike and the project cannot disagree.

Run by the author on PostgreSQL 16 with the real roles from 0001 (plain `psql`, not Prisma): a stub
database holding a user, a session, an account, a verification and a foreign key to the user;
the migration applied over it; every row kept, new columns backfilled, the foreign key and the table
owner (`recon_owner`) unchanged. As the suite's roles: `recon_readonly` still cannot read `account` or
`SELECT *` from `"user"`, and gets only its listed columns; `recon_worker` cannot update `"user"` or
read `account."accessToken"`; `recon_api` can write the new columns and still cannot DELETE a user; the
role CHECK still rejects `SUPERUSER`; the suite's fixture insert (no `updatedAt`) still works.

### What 3C does not prove

- **Anything Prisma runs** (since confirmed on your machine: `migrate deploy`, both `migrate diff`
  commands, `pnpm db:suite` at 84 passed). The snapshot lacked db-kit 0002, 0004 to 0011 and 0013, so even the plain-SQL check above
  covered the auth tables only, not the whole suite.
- **`packages/db/test/schema.test.ts`** is not in the snapshot. The schema gains three plain
  `@@index` lines and no model, so counts of tables and partial indexes hold, but a test that counts
  every index would notice.
- **The proxy.** `trustProxy` set to the right address or hop count behind Caddy (T0b.6; answered in 3F: an
  address, a hop count does nothing), and the real client address in a browser flow (T0b.4; observed in 3D, answer 6).
- **More than one API process.** The limiter's counters are in memory (ARCHITECTURE.md accepts one
  process). Nothing here limits per account or locks one out: five guesses a minute per address is the
  only limit.
- **Figures.** Neither limit is tuned; see answer 4.
- **The Origin check** (3B; answered for one case in 3D), **Node 24**, **PostgreSQL 17**, **a real HTTP server** (3D).
- **Password reset and change.** Neither is enabled; if they are, the strict rule already covers them
  because it is the default.

### For T1.x

- T1.1: set `disableSignUp`, create users through the internal adapter, decide whether `get-session`
  stays reachable, and read `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL`.
- T1.3: `authorize` is the model for the per-route role check; deactivating a user must also delete
  that user's sessions; map the Fastify body errors in answer 3.
- T1.4: set the real figures and decide whether sign-in also needs a per-account limit.

### For T0b.14 (3C)

Status: ready to apply. T0b.14 should make these edits and close the items.

- ARCHITECTURE.md section 3.4: roles are additional fields enforced by project code (not the admin
  plugin); `@fastify/rate-limit` 11.3.0 on the auth catch-all with Better Auth's limiter off; the base
  path stays `/api/auth`; the body is re-serialised; the limiter must read `request.ip` and never
  `X-Forwarded-For` directly.
- ARCHITECTURE.md section 10: "Better Auth roles, base path, rate limits" can move to verified by the 3C
  tests, with "the proxy and the figures" still open for T0b.6 and T1.4.
- DATA_MODEL.md (done in T0b.3): section 8.1 and the stub notes now say the placeholder is replaced.

## 3D. Single origin and Next forwarding (T0b.4)

**Questions.** Scenario 4: with Caddy in front, does the browser see one origin, is the session cookie
first-party, and is CORS unneeded? Scenario 5: does a Next server component that forwards the browser's
cookie to `/api/v1/me` get the user when someone is signed in, and is an anonymous request rejected by the
API itself and not just redirected by Next?

**Result.** Each is answered by `test/stack.stack.test.ts` (12 tests), which talks only to Caddy. Confirmed on
your machine (13 Dec 2026): `test:stack` and the browser steps in docs/SETUP.md ("3D") worked as expected. In the
author's scratch run all 12 pass, with the pieces below running for real: the project's unchanged `Caddyfile`
(Caddy 2.10.0 binary, port edited to 8081 in a scratch copy), `next dev` 16.4.6 (`spikes/spike-3-next`), the spike
API (`stack:serve`) and PostgreSQL 16.16, on Node 22.23.5. **Not run by the author, and covered by your
run:** the Compose proxy (`caddy:2.11.9-alpine`), Docker, Windows, `host.docker.internal`, and a browser.
Your run's output (13 Dec 2026) is recorded in answers 2, 5 and 6, and it matches the author's except for the
client address in answer 6; the other figures below are from the author's scratch run. Besides the stack test: 76 new tests with no database (all pass), 4 new database tests (pass), and
nine deliberate breakages of the code the unit tests guard (following redirects, always sending a cookie
header, accepting any role, treating 403 as not rejected, ignoring `Max-Age`, no port upper bound, an open
`proxy-info`, a client that follows redirects, a client that sends no Origin), each caught by a test. The stack
test itself was not mutation-checked.

### Versions (3D)

No new pin. `spikes/spike-3-next` is a new workspace package (`next`, `react`, `react-dom`, `zod`, all
`catalog:`), and `tsx` (`catalog:`) joins the spike's devDependencies for `stack:serve` and `stack:prepare`.
The scratch install used npm, as in 3B and 3C: your lockfile decides.

### Answers

**1. One origin (scenario 4).** Caddy sends `/api/*` to the API and everything else to Next. Test: the same
origin returns the spike page (HTML containing the result element) for `/` and Fastify's own JSON
`{"code":"UNAUTHENTICATED"}` for `/api/v1/me`. Had `/api/*` gone to Next it would be an HTML 404. No response the
test saw carried an `Access-Control-*` header, and an `OPTIONS` request with an `Origin` and
`Access-Control-Request-Method` got a plain 404 from Fastify and no CORS headers.

**2. The cookie is first-party.** Measured on the sign-up response through Caddy:
`better-auth.session_token=...; Max-Age=604800; Path=/; HttpOnly; SameSite=Lax`. No `Domain` attribute (so
host-only: the browser keeps it for this exact host and sends it on both the page and the API request), and
no `Secure` on plain `http` (that is T0b.6). The same cookie, sent back from the jar, makes `/api/v1/me`
answer 200 and the page draw the user.

**3. Forwarding works (scenario 5).** With the browser's cookie the page draws name, email and role, and they
equal what `/api/v1/me` returns for the same cookie. The page sends the raw `cookie` header to the API at
`API_INTERNAL_URL` (not through Caddy) and nothing else: neither the page nor `/api/v1/me` contains the
cookie value, the decoded value or the token, and `/api/v1/me` has exactly `id`, `name`, `email`, `role`.

**4. The API does the rejecting.** An anonymous call to `/api/v1/me` through Caddy is a 401 with
`{"code":"UNAUTHENTICATED"}`, `application/json` and no `Location`. The anonymous page answers 200 with no
`Location` and draws "rejected 401 UNAUTHENTICATED": it reports, it does not decide. Two cases show Next cannot
be the one deciding: a cookie with its last character changed (Next forwards it as it is; the API answers 401
and the page draws that) and a cookie that was signed out through the proxy (the old copy gets 401 at the API
and on the page).

**5. The Origin check from 3B (observed, not asserted).** Through the real server, with the right password and
no cookie:

| Request | Answer |
| --- | --- |
| `Origin: http://evil.example` | 403 `{"message":"Invalid origin","code":"INVALID_ORIGIN"}`, no session cookie |
| `Origin` equal to Caddy's origin | 200 and a session cookie |
| no `Origin` header | 200 and a session cookie |

So the check works on this path, with `baseURL` set to Caddy's origin. 3B saw it accepted under `inject()`, and
the cause of that difference is still not known. Not probed: a request that carries a cookie, and routes other
than sign-in. The stack test prints the foreign-Origin line but does not assert it (the three rows above are
from `curl` through Caddy).

**6. What the API sees behind the proxy (observed).** `proxy-info` through Caddy, two runs:

| Run | `ip` | `forwardedFor` | `forwardedProto` | `forwardedHost` / `host` |
| --- | --- | --- | --- | --- |
| Author, Caddy binary on Linux | `127.0.0.1` | `127.0.0.1` | `http` | `localhost:8081` |
| Yours, Compose proxy on Windows | `127.0.0.1` | `172.19.0.1` | `http` | `localhost:8081` |

Caddy adds the three `X-Forwarded-*` headers and passes `Host` through. With `trustProxy` off, `request.ip` is the
address that connected to the API. In your run that is loopback, not Caddy's container address: the proxy
reaches the API through `host.docker.internal`, and the connection arrives on the host as loopback (that last
step is an inference from the two values, not something the test shows). `X-Forwarded-For` is the address Caddy
saw for the browser, `172.19.0.1`, which looks like the Compose network's gateway and not the browser's own
address. **Neither value identifies the caller.** For T0b.6: behind this dev proxy the limiter's key is
`127.0.0.1` with `trustProxy` off and `172.19.0.1` with it on, the same for every caller either way. What the
real client address is depends on the production proxy and host, which T0b.6 has to measure there, not here.

### What 3D does not prove

- **Docker, the pinned image and Windows, in the author's run.** The author's figures come from the Caddy 2.10.0
  binary on Linux. Your run covered the Compose proxy on Windows and passed; its output is in answers 5 and 6.
- **A real browser, by test.** A script has no CORS enforcement and no preflight, so "the browser sends no
  preflight" and "no CORS error in the console" rest on the manual steps (which you ran), not on a test.
- **`Secure` cookies behind TLS and the real `trustProxy` setting** (T0b.6, answered in 3F). The login limiter was off.
- **`next start`.** Only `next dev` ran. A production build has no `/api` rewrite; the proxy is the only router.
- **The Origin check with a cookie, or on other routes** (answer 5).
- **Node 24 and PostgreSQL 17.**

### For T1.x

- T1.1: `apps/web` gets its `me` method in `createApi` and the page uses `serverApi()`, which already forwards
  the raw `cookie` header the way `spike-3-next` does. Do not build a second forwarding path.
- T1.3: `INVALID_ORIGIN` is a 403 in Better Auth's own `{message, code}` shape, not the contract's: map it with
  the other Better Auth errors.

### For T0b.14 (3D)

Status: ready to apply. T0b.14 should make these edits and close the items.

- ARCHITECTURE.md section 10: "single origin and Next forwarding" can move to verified by 3D. The Origin check
  can move to "works through a real server for sign-in; cause of the `inject()` difference unknown".
- ARCHITECTURE.md / ADR 0013: server components forward the browser's `cookie` header as received and call the API
  directly at `API_INTERNAL_URL`; Caddy is only on the browser's path.
- ARCHITECTURE.md section 10, the proxy: still open for T0b.6, which now has the dev-proxy values (answer 6):
  `request.ip` is `127.0.0.1` and `X-Forwarded-For` is `172.19.0.1`, and neither is the browser's address.


## 3E. Contracts, uploads and tests (T0b.5)

**Questions.** Scenario 6: do the contract schemas, through the Zod type provider, give problem details
with a stable `code`, strip unknown response fields, and generate an OpenAPI document that matches?
Scenario 7: do `@fastify/multipart` limits reject an oversize upload before it is buffered fully?
Scenario 8: are these flows covered by `inject()` with no network?

**Result.** Yes to all three, with one test that needs a loopback socket (see "What 3E does not prove").
79 new tests in four files, no database: `contract.inject.test.ts` (43), `upload.inject.test.ts` (25),
`openapi.inject.test.ts` (8) and `upload.loopback.test.ts` (3). In the author's scratch run (Node 22.23.5,
npm, your `catalog:` versions) the whole suite of `packages/contracts` and the spike passed, 269 tests with
the database and stack tests left out. Ten deliberate breakages of the code these tests guard (below)
were each caught. **Run by the project owner on Windows, 15 Dec 2026:** every pnpm suite passed, including lint, after the
loopback fix (Findings, ADR 0016). The Node version of that run was not recorded. In the scratch run, ESLint
10.16.0 with your config and `tsc` were clean on the spike, and the new files were formatted with
Prettier 3.10.1.

### Versions (3E)

New, exact, in the `catalog:` block: `fastify-type-provider-zod` 7.0.0 (24 Jun 2026),
`@fastify/swagger` 9.9.5 (16 Nov 2026), `@fastify/multipart` 10.1.9 (16 Nov 2026), `openapi-types` 12.1.3
(a peer of the provider). Unchanged: `fastify` 5.12.8, `zod` 4.6.7, `fastify-plugin` 6.0.1. The spike gains
`@parity/contracts` (workspace) and `zod` as dependencies. Newer releases were skipped on purpose (the
rule is at least 14 days old): `@fastify/multipart` 10.1.10 (12 Dec), `@fastify/swagger` 9.9.6 and 9.10.0.

### What each line of the task's Build and Done-when text maps to

| Text                                                | Test (file)                                                                                              |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Zod request schemas from `packages/contracts`       | "rejects minor given as %s" (8 cases), "reports every failing field at once" (contract)                  |
| Validation errors: problem details, stable `code`   | every `expectProblem` call parses the body with the contract's `ProblemSchema` (all files)               |
| Response serialization strips unknown fields        | "drops a field the handler leaked", "strips a column the repository returned" (contract)                 |
| The generated OpenAPI matches                       | "describes the request body exactly as the contract schema does", "documents problem responses ..."      |
| Query: no coercion, defaults, unknown parameters    | "hands the handler a NUMBER", "rejects limit=%j" (9 cases), "reports unknown parameters by name"         |
| A handler that breaks the contract is a 500         | "answers 500 INTERNAL_ERROR, without detail, when the handler breaks the response schema" (contract)     |
| `@fastify/multipart` size limit                     | exactly the limit passes, one byte over is `FILE_TOO_LARGE`, a 32 MiB stream (upload)                    |
| `@fastify/multipart` file-count and field limits    | second file, too many fields, long field, duplicate field (upload)                                       |
| Oversize rejected before buffered fully             | "answers 413 long before a 128 MiB file is sent", both modes; the 415 case (loopback)                    |
| Scenario 8: `inject()`, no network                  | every file except the loopback one; each asserts `server.listening` is `false`                           |
| Versions recorded                                   | "Versions (3E)" above, ADR 0016 Decision 1                                                               |

### Answers

**1. The provider's errors are not Ajv's.** `keyword` is the lowercase Zod issue code, `params.keys` lists
unknown keys, `instancePath` is `/items/1/x` (root is `/`), and `error.validationContext` names the failing
part (`body`, `querystring`). The mapper turns them into the contract's notation (`items[1].x`), the code
into upper case, and each unknown key into its own `UNKNOWN_PARAMETER`. A body that is not an object (a
`text/plain` string) gets path `body`. Invalid JSON, an empty JSON body and a poisoned prototype are all
`422 VALIDATION_FAILED`, an unparsable content type is `415`, and an unknown route is a `NOT_FOUND`
problem.

**2. Coercion and first-error are gone.** `minor` given as `970000`, `12.5`, `"12.50"`, `"1e3"`, `"007"`,
`" 7"`, `""` or `null` is refused with a field error at `minor`. A missing value is `REQUIRED`; a number, a float and `null` stay `INVALID_TYPE`. `{ minor: 1.5, currency: "ngn" }` reports
both fields. `?limit=2` reaches the handler as the number `2`; `0`, `101`, `-1`, `1e1`, `" 7"`, `abc`,
`1.5`, `1000` and an empty value are refused. A bad `limit` plus two unknown parameters gives three errors.

**3. Stripping works in both routes.** A handler that returned `ledgerNote`, and rows that carried
`rawPayload`, produce responses without them. A repository bug (`minor` as a number) is a
`500 INTERNAL_ERROR` with no detail, and the log says "the response did not match its schema".

**4. The generated OpenAPI** (3.1.0, 3 paths, valid under `@apidevtools/swagger-parser`): the request body
equals `z.toJSONSchema(schema, {io: "input"})` without `$schema`; `minor` is a string; `limit` is
documented as a digit string (`^\d{1,3}$`), because that is what arrives; every problem response lists
the contract's error codes and the contract's required keys. `z.guid()` is emitted with `format: "uuid"`
(Findings, ADR 0016).

**5. Uploads.** With the tests' 1 MiB limit (the default is 25 MiB), exactly 1 MiB passes and 1 MiB plus
one byte is `413 FILE_TOO_LARGE`. A 2 MiB file passes under the default. A `.json` file with
`application/json` is accepted; a `.csv` name claiming JSON, or the reverse, is `415`. A second file, a sixth
field, a field over 1 KiB and a repeated field are `422` with `TOO_MANY_FILES`, `TOO_MANY_FIELDS`,
`FIELD_TOO_LONG` and `DUPLICATE_FIELD`. A wrong extension, a wrong MIME type, no extension and a JSON
request body are `415`. A missing file and a missing account are reported together. A body cut mid-stream or
without its closing boundary is `422`, not `500`. After any rejection the next upload works.

**6. Early stop, measured on a real socket (127.0.0.1).** A client streaming a 128 MiB file had sent less
than 16 MiB when the `413` arrived, with and without `Content-Length` (about 4 MiB in the author's runs).
A `.exe` with a bogus MIME type got its `415` just as early. Before the `limit`-event fix the same client
had sent all 256 MiB first. The loopback file passed 15 runs in a row on Linux. On Windows the client got `ECONNRESET` before it could
read the answer, so the test accepts either the status or a reset, and checks that the server still works
afterwards (ADR 0016, 3E, Findings). `inject()` cannot show any of this.

### Breakages the tests caught

Each was applied to the code in a scratch copy and made at least one test fail: no destroy on the `limit`
event (2 tests), no `.strict()` on the request body, no `Connection: close` on `413`, ignoring `params.keys`, not
wrapping parser errors, no file-type check before reading, no serializer compiler, no validator compiler,
the `REQUIRED` mapping switched off (3 tests) and `.json` removed from the allowed types (1 test). Removing `Connection: close` fails only the header
assertion: Node adds it itself when it did not read the body, so the explicit header is belt and braces.

### What 3E does not prove

- **CI.** The owner's run on Windows passed every pnpm suite, including lint (15 Dec 2026). The hosted
  pipeline (T0.5) has not run this change, and the Node version of the owner's run was not recorded.
- **The early stop behind Caddy.** The loopback test talks to the API directly. A proxy may buffer a
  request body before the API sees it. Caddy's behaviour with large uploads is not tested.
- **Whether a client can READ the 413.** On Linux loopback it did; on Windows loopback it got a reset
  instead. Browsers and Caddy are untested, so the UI must not depend on it.
- **Real content.** The type check trusts the file name and MIME type the client sent. Nothing parses,
  decodes or scans the CSV.
- **The multipart form in OpenAPI.** Known gap (answer 4 and ADR 0016).
- **Other multipart edge cases:** nested or `filename*=` names, very many parts in one chunk, slow clients
  and timeouts.
- **A client that stops reading the response** while still sending.

### For the slice that moves `apps/api` to the provider

See ADR 0016, 3E, "Consequences": four code changes. Decided on 15 Dec 2026: the upload field-error codes
and `REQUIRED` (now in BACKEND_CONTRACT 1.1) and the 25 MiB default. The change is task T0b.15 in
BUILD_PLAN (2.5h, before S1).

### For T0b.14 (3E)

Status: ready to apply. T0b.14 should make these edits and close the items.

- ARCHITECTURE.md section 12: `fastify-type-provider-zod` becomes "Verified (15 Dec 2026, tests)" with the
  7.0.0 set above; `@fastify/swagger` and `@fastify/multipart` leave the "Unverified" row (rate-limit left it in 3C).
  Add: Fastify's `bodyLimit` does not apply to multipart routes; busboy needs its `limit` event, not
  `truncated`, to stop early; `isResponseSerializationError` throws on a primitive.
- ARCHITECTURE.md line "Settled in T0.6": add a "Settled in T0b.5" sentence with the pinned set and decision 2.
- ARCHITECTURE.md section 9, scenarios 6 to 8: mark passed, and scenario 8's "no network" with the one
  loopback exception.
- BUILD_PLAN.md: T0b.5 is ticked (15 Dec 2026), with "Done in ADR 0016 (part 3E), evidence in
  `spikes/spike-3-fastify/RESULT.md`" in its Build line.
- BACKEND_CONTRACT.md: the upload field-error codes and `REQUIRED` are already added (3E). S3 confirms
  the 25 MiB upload default against real files.

## 3F. Proxy details and real signed fixtures (T0b.6)

**Questions.** Scenario 9: does the login limit key on the real client address behind Caddy, and are `Secure`
cookies issued correctly behind TLS termination? Scenario 10: do the Paystack `t.` plus raw-body construction and
the 300-second window hold on a real capture (including a rotation overlap), which reading of the Flutterwave v4
header is true, and what are each provider's real dedupe identifiers?

**Result.** Both pass (16 Dec 2026). Scenario 9: yes, with three things the plan did not expect (answers 1 to 3).
Scenario 10: the Paystack construction (`t.` plus the raw body, the 300-second window, a rotation overlap) holds on
real captures, the Flutterwave v4 conflict is settled (it is an HMAC, answer 8), and the dedupe identifiers are
recorded, with two of them still open (answers 7 and 9).

What ran where. In the owner's run: `test:proxy` 6 of 6 (Docker's Caddy, TLS from its local CA, the 3B Postgres
database), and `real-fixtures.test.ts` 46 of 46 over five real captures, with the Paystack and Flutterwave test
secrets revoked or rotated in the dashboards afterwards. These figures and the observation lines below are the
owner's report: the committed files were not seen by whoever wrote this section. In the author's scratch run before
that (Node 22.23.5, your `catalog:` versions, Prettier 3.10.1): 182 new tests with no database and no Docker, all
passing, 9 more listed as skipped, and scenario 9 run live behind a real Caddy 2.11.9 binary over Better Auth's
memory adapter. That run is why the failure messages and the wait-out of the limiter are known to work.

### Versions (3F)

Nothing new is pinned. `fastify` 5.12.8, `@fastify/rate-limit` 11.3.0, `better-auth` 1.7.30, `zod` 4.6.7, `vitest`
5.1.2, `typescript` 6.0.3, and Caddy 2.11.9 (binary on Linux for the live run; Compose pins the same version).

### What each line of the task's Build and Done-when text maps to

| Text                                                      | Where                                                                                              |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Login rate limit keyed by client IP behind Caddy          | `trust-proxy.test.ts` (hand-made proxy), `proxy.stack.test.ts` "trips the login limiter" (live)    |
| `Secure` cookies behind TLS termination                   | `secure-cookies.test.ts` (library), `proxy.stack.test.ts` first three tests (live, over https)     |
| Open test accounts, a tunnel, a signing secret            | Done by the owner, 16 Dec 2026 (SETUP.md, "3F", Part 2)                                            |
| Captures written byte-exact by a small capture endpoint   | `capture-server.ts`; `real-fixtures.synthetic.test.ts` "stored the body byte for byte"             |
| `t.` plus raw body and the 300 s window on a real capture | `real-fixture-suite.ts`, "verifies ... at the moment it arrived" and "just outside the window"      |
| Including a rotation overlap                              | `real-fixture-suite.ts`, "Paystack: rotation overlap"                                              |
| The Flutterwave v4 HMAC documentation conflict            | `real-fixture-suite.ts`, "matches exactly one reading of the header"                               |
| The real dedupe identifiers                               | `[3F observation]` lines from the identifier and resend checks                                     |
| Scenarios 9 and 10 pass                                   | Both, 16 Dec 2026                                                                                  |

### Answers

**1. A hop count does nothing in Fastify 5.12.8.** `trustProxy: 1` (or 2) gave `request.ip` equal to the peer for every
case measured, exactly like `off`: `lib/request.js` turns a number into "trust no one", on purpose, and the typings no
longer list a number. So the setting must be the proxy's address or range. With the address named, `request.ip` is the
client address Caddy appended, a caller that reaches the API directly is ignored whatever header it sends, and an
IPv4 proxy shown as `::ffff:a.b.c.d` is still the proxy. `TRUST_PROXY` is parsed by `trust-proxy.ts`, which refuses
`true`, `*`, a number and any range wider than a proxy (ADR 0016, 3F, decision 1).

**2. Caddy replaces what a client sends; the limiter then holds.** Measured live (Caddy 2.11.9): a client that sent
`X-Forwarded-For: 6.6.6.6`, `X-Forwarded-Proto: http` and `X-Forwarded-Host: evil.example` reached the API with
`x-forwarded-for` equal to the address Caddy saw, `x-forwarded-proto: https` and `x-forwarded-host: localhost:8443`.
Caddy REPLACES them for a client it does not trust; it does not append. With the proxy named and the limiter on,
sign-in attempts that each carried a new `X-Forwarded-For` answered `401, 401, 401, 401, 429` (the sign-up before them
used the first of the five), and the 429 body was `RATE_LIMITED` with a `Retry-After`. By hand-made requests: callers
behind one proxy have their own buckets; with no proxy named they share one, as 3D saw.

**3. A `Secure` session cookie has a different name, and the base URL alone decides it.** Behind TLS the cookie is
`__Secure-better-auth.session_token; Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=Lax`, with no `Domain`. The
library adds the `__Secure-` prefix to every cookie it marks Secure. The same value sent under the old name gives
no session (401 on `/api/v1/me`, `null` from `getSession`). `Secure` is set if and only if the base URL starts
with `https://`: `X-Forwarded-Proto: https` does not set it, nor does `NODE_ENV=production`. The API receives plain
http from the proxy, so a base URL mistyped as `http://` in production gives a cookie without `Secure` and no
error. `advanced.useSecureCookies: true` forces it (now `createAuth`'s `secureCookies` option), and `false` on an
https origin removes it. Anything that reads the cookie by name must use `sessionCookieName(secure)`.

**4. The capture endpoint keeps the bytes.** Through the real `node:http` endpoint, a body with a CRLF, `50.00`, `1.50`
and an escaped character came back identical, with its size and SHA-256 recorded. A body changed afterwards (line
endings converted) is reported by the loader as "not the captured bytes". A `.meta` that does not parse, a `.body`
with no `.meta`, and an API secret key (`sk_`) in the secrets file are each reported without echoing the value. It
answers 404 to a wrong token, provider or path, 405 to a GET, 413 over 1 MiB (declared or streamed), 503 at the file
cap, and it drops `cookie` and `authorization` before writing.

**5. The checks pass on made-up data and fail where they should.** Over six synthetic deliveries (a normal one, its
resend, a rotation overlap, Flutterwave v4 and v3, and one with credentials a tunnel might add) every check passes; each negative control (one byte, re-serialised
body, wrong secret, the secret without `whsec_`, `t` changed, outside the window, a static v3 hash accepting a
changed body) behaves as written. These say nothing about what the providers send.

**6. Real client address, off the peer (the owner's run, Docker Desktop on Windows).** The API saw the connection from
`127.0.0.1` (Caddy) and the client as `172.20.0.1` (the Compose network's gateway, which is what a request from this
machine looks like). With the proxy named, `request.ip` was `172.20.0.1`, not the peer, and a spoofed
`X-Forwarded-For: 6.6.6.6`, `-Proto: http` and `-Host: evil.example` were replaced by `172.20.0.1`, `https` and
`localhost:8443`. Sign-in attempts with a new `X-Forwarded-For` each: `401, 401, 401, 401, 429`. So on a real Docker Caddy the
address to name in `SPIKE_3F_TRUST_PROXY` is `127.0.0.1`, as in 3D. What this still does not show is a client on the
internet, whose address is not the gateway (T0b.13).

**7. Paystack, real captures (three deliveries, test mode).**

- **`Paystack-Signature` verifies with the production verifier**, using `t.` plus the raw body, at the moment each delivery
  arrived. `t` equalled the arrival second on all three (0 s before arrival), so the 300-second window has plenty of room; the
  tests also refuse a copy outside it, with one changed byte, with the wrong secret, and with `t` changed.
- **The key is the whole secret, `whsec_` included**: the same secret without the prefix does not verify.
- **The header shape**: `t=<unix seconds>,v1=<kid>:<signature>`, with a kid like `whk_79be6ad9`.
- **A rotation overlap carries two `v1` entries**, here `whk_795ed627` and `whk_79be6ad9` (the new key's first), and **either
  secret alone verifies the delivery** (2 of 2). Both entries stayed on the resend a minute and a half later, inside the overlap.
- **The deprecated `X-Paystack-Signature` is still sent next to the current header**, 128 characters, on all three. Whether it
  verified depends on whether `SPIKE_3F_PAYSTACK_SECRET_KEY` was set for the run, which was not reported.
- **The body was already compact JSON**: `JSON.stringify(JSON.parse(body))` equals the bytes for all three. So the
  "re-serialised body is refused" control proved nothing on these captures. The raw-body rule is still right (key order,
  spacing and number formatting are the provider's to change), but no real Paystack body has shown the hazard; the synthetic
  captures do.
- **Fields**: `event` (`charge.success`), `data.id` a number, `data.reference` a string, `data.status`, `data.amount` an
  integer (`100000`), `data.currency` (`NGN`), `data.paid_at` and `data.created_at` ISO strings. If the test payment was
  NGN 1,000, `100000` is kobo, the minor unit (check what you paid; T8.1 must not assume).
- **Other headers seen**, none of which to rely on: `x-paystack-integration-id`, `traceparent`, `tracestate`, four
  `x-datadog-*`, `user-agent`, `x-forwarded-*` (from the tunnel).
- **A resend is the same bytes, signed again.** The same event (`data.id` 6866854352) arrived twice, 99 seconds apart:
  bodies byte-identical, SHA-256 identical, `Paystack-Signature` different (`t` 1797430955 and 1797431054). So the placeholder
  dedupe key, SHA-256 of the raw body, absorbs a dashboard resend. One resend of one event is the whole evidence: a delivery
  retried after a failure may behave differently and was not captured.

**8. Flutterwave v4 is an HMAC.** The `flutterwave-signature` header matched the **Base64 HMAC-SHA256 of the raw body keyed
with the secret hash** and nothing else (not the hex HMAC, not the static secret). The documentation conflict is settled in
favour of the HMAC, and `verifyFlutterwaveSignature` needed no change. The older **v3 `verif-hash` header is a static copy
of the secret hash**: a changed body is accepted, so for v3 nothing but the secret protects the endpoint.

**9. Flutterwave, the rest of what arrived.**

- **v4 deliveries come through Svix**: the headers include `svix-id`, `svix-signature`, `svix-timestamp` and
  `x-loop-prevention` next to `flutterwave-signature`. Their values were not examined here. `svix-id` is the likely per-message
  identifier and `svix-timestamp` a replay check, which is unconfirmed.
- **v4 body** (924 bytes): `webhook_id` (`wbk_...`), `type` (`charge.completed`), `timestamp` (milliseconds, a number),
  `data.id` (`chg_...`), `data.reference`, `data.status` (`succeeded`), `data.amount` (`1000`, a number),
  `data.currency`, `data.created_datetime`. If the test payment was NGN 1,000 this is the major unit, unlike Paystack's kobo.
- **The body `timestamp` was 95 ms AFTER the arrival time** (age -95 ms). An event-age check must tolerate a little skew
  in the future, or it will refuse a good delivery.
- **`webhook_id` may be the webhook, not the event.** With one v4 capture there is no way to tell whether it changes per
  event. It is not a dedupe key until a second v4 event shows it differing (or `svix-id`, or `data.id` with `type` and
  `status`, is chosen).
- **v3 body** (798 bytes): a numeric top-level `id` (`10677358`), no top-level `timestamp`.
- **No Flutterwave resend was captured**, so nothing is known about how either version repeats an event.

**10. The checks.** They ran 46 of 46 on the real folder. The completeness check (a Paystack delivery, a rotation
overlap, an event delivered twice, a Flutterwave `flutterwave-signature`) passed, so the folder holds every kind T0b.6 asked for.

### Breakages the tests caught

Twelve deliberate breakages of the new code (a mutation run, scratch). Eleven were caught: the parser accepting a
bare number (4 tests failed), accepting `true` and `*` (5), the stack app ignoring the proxy option (1),
`secureCookies` dropped (4), the capture token not checked (3), the endpoint converting line endings (6), the `cookie`
header kept in a capture (1), a v4 failure falling through to v3 (1), an empty `verif-hash` allowed (1), and the "what is
still missing" check losing its resend requirement (1) or its rotation requirement (1). The twelfth, disabling that
completeness check altogether, was **not** caught at first: nothing tested the check that decides whether the capture
is done. It is now a function (`missingCaptureKinds`) with its own test, which is how the last two were found.

### What 3F does not prove

- **How either provider behaves outside what was captured.** One Paystack resend of one event; no delivery retried after a
  failure; no Flutterwave resend; one v4 and one v3 delivery; no event other than `charge.success` and `charge.completed`;
  one account in each provider. The amounts' units are inferred from the payments' sizes, not read from a document.
- **Whether `webhook_id`, `svix-id` or `svix-timestamp` are usable.** Their values and behaviour were not examined.
- **The deprecated Paystack header verifying** (it needs `SPIKE_3F_PAYSTACK_SECRET_KEY`, and the report does not say it was set).
- **The real client address of a person on the internet.** Observed: the client as the Compose gateway, off the peer. Not
  observed: an address from outside this machine, behind the hosted proxy and any platform load balancer in front of it. The
  production proxy chain is T0b.13's.
- **A real browser keeping a `Secure` cookie from a page with an untrusted certificate** (SETUP.md, "3F", lists the six
  steps; the report covers the test, not those steps).
- **A second API process.** The limiter's counters are in memory, as in 3C.
- **ESLint.** The repository snapshot has no ESLint config, so the new files were type-checked and formatted, not linted.
- **CI**, and `stack-app.db.test.ts` (changed: two new `proxy-info` fields), unless the owner's database run included it.

### For T1.x

Set `TRUST_PROXY` to the proxy's address and never a number or `true`, and keep the API reachable only through the
proxy. Pass `secureCookies: true` in production and read the session cookie through `sessionCookieName`.

### For T0b.14 (3F)

Status: ready to apply. T0b.14 should make these edits and close the items.

- ARCHITECTURE.md section 9: scenario 9 and scenario 10 become "Passed (16 Dec 2026)", with answers 1 to 3 and 6 to 10.
  The API hardening baseline paragraph already says the proxy is named by address (edited in 3F).
- ARCHITECTURE.md section 10 and the provider rows of section 12:
  - Paystack: `Paystack-Signature: t=<unix s>,v1=<kid>:<signature>[,v1=...]`, kid `whk_xxxxxxxx`, key = the whole `whsec_` secret,
    `t.` plus raw body, 300 s window (`t` was the arrival second); two `v1` during a rotation overlap, either secret enough; the
    deprecated `X-Paystack-Signature` is still sent. Mark the construction **Verified** (16 Dec 2026, real capture).
  - Paystack resend: same bytes, new signature and `t`, so SHA-256 of the raw body absorbs it (one resend observed). The
    placeholder dedupe key stays, with `event` plus `data.id` as the readable form. Remove "placeholder" only after a
    failure-retry is seen.
  - Flutterwave: v4 `flutterwave-signature` = Base64 HMAC-SHA256 of the raw body with the secret hash (**the conflict is
    resolved**, not static); v3 `verif-hash` = the secret hash itself, signs nothing. v4 is delivered through Svix (`svix-id`,
    `svix-signature`, `svix-timestamp`). Body `timestamp` is milliseconds and can be slightly in the future. `webhook_id` is
    not yet a dedupe key.
  - Amount units: Paystack `data.amount` is an integer and Flutterwave v4 `data.amount` a number. Confirm each against the
    payment made before writing "minor" or "major" units into the doc.
  - Also add: a hop count is refused, a `Secure` cookie is renamed `__Secure-`, `Secure` follows the base URL alone.
- BUILD_PLAN.md: T0b.6 is ticked (16 Dec 2026). T1.1: `secureCookies: true`, `sessionCookieName`, `TRUST_PROXY` by address.
  T8.1: start from `paystack-signature.ts`; Flutterwave from `flutterwave-signature.ts` (v4 first), and both against the real
  fixtures. T8.2: decide the Flutterwave dedupe key after capturing a second v4 event, and record `svix-id` and
  `svix-timestamp` behaviour then.
- BACKEND_CONTRACT.md: nothing changes. `RATE_LIMITED` is unchanged.
