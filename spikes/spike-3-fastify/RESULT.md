# Spike 3: Fastify API, raw-body webhooks and cross-process auth

Spike definition: `docs/ARCHITECTURE.md` section 9, "Spike 3". Decisions: `docs/adr/0016-spike-3-fastify.md`.
Spike code is evidence. It is never imported by an app (`docs/BUILD_PLAN.md`, section 10).

| Part | Task  | Scenarios | Status                   |
| ---- | ----- | --------- | ------------------------ |
| 3A   | T0b.1 | 1, 2      | **Passed** (11 Dec 2026) |
| 3B   | T0b.2 | 3 (core)  | **Passed** (12 Dec 2026) |
| 3C   | T0b.3 | 3 (rest)  | Not started              |
| 3D   | T0b.4 | 4, 5      | Not started              |
| 3E   | T0b.5 | 6, 7, 8   | Not started              |
| 3F   | T0b.6 | 9, 10     | Not started              |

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
  off a cross-site POST in a browser.
- **`sql/schema.sql` equals the generated schema.** It is written by hand in the form Prisma prints.
  The check is the `migrate diff` command in `docs/SETUP.md`, and it has not run.
- **A real HTTP server.** Everything uses `inject()`. No port, no Caddy, no browser (T0b.4).
- **Node 24 and PostgreSQL 17**, and anything under load: two sign-ins at once, a burst of failures.
- **Roles, `isActive`, the base path, rate limiting** (T0b.3), **`Secure` cookies and `trustProxy`**
  (T0b.6). **Password change and reset**, and email verification, which is off, so an unverified user
  can sign in.
- **The re-serialised body.** The catch-all gives `auth.handler` `JSON.stringify` of the parsed body.
  It works for these endpoints (key order and spacing do not matter to them). Whether it is safe for
  every endpoint is T0b.3's question.

### For T0b.3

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
