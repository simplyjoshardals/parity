# ADR 0016: Spike 3, Fastify API, raw-body webhooks and cross-process auth

Status: In progress. Part 3A accepted, 11 Dec 2026 (task T0b.1). Parts 3B to 3F add their own sections.

Evidence and test mapping: `spikes/spike-3-fastify/RESULT.md`.

## Context

ARCHITECTURE.md section 9 defines Spike 3 as ten scenarios, and BUILD_PLAN splits it into T0b.1 to
T0b.6. T0b.1 (3A) takes scenarios 1 and 2: a webhook plugin with its own raw-body parser that
verifies Paystack's current `Paystack-Signature` scheme and the deprecated `X-Paystack-Signature`,
and absorbs a duplicate delivery. Done when both scenarios pass as `inject()` tests.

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
