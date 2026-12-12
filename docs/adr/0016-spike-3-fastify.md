# ADR 0016: Spike 3, Fastify API, raw-body webhooks and cross-process auth

Status: In progress. Part 3A accepted, 11 Dec 2026 (task T0b.1). Part 3B accepted, 12 Dec 2026 (task T0b.2). Parts 3C to 3F add their own sections.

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
   unverified.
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
general (T0b.3). Caddy, the Next.js forwarding and cross-origin behaviour (T0b.4). `Secure` cookies behind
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
- Open for T0b.3: the generated tables differ from the stub, and the generated model names are PascalCase
  where the project's `schema.prisma` has lowercase ones (RESULT.md, "For T0b.3").
- Open for T0b.14: see RESULT.md, "For T0b.14 (3B)".
