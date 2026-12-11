# Spike 3: Fastify API, raw-body webhooks and cross-process auth

Spike definition: `docs/ARCHITECTURE.md` section 9, "Spike 3". Decisions: `docs/adr/0016-spike-3-fastify.md`.
Spike code is evidence. It is never imported by an app (`docs/BUILD_PLAN.md`, section 10).

| Part | Task  | Scenarios | Status                   |
| ---- | ----- | --------- | ------------------------ |
| 3A   | T0b.1 | 1, 2      | **Passed** (11 Dec 2026) |
| 3B   | T0b.2 | 3 (core)  | Not started              |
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
