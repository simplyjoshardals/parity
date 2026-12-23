# BUILD_PLAN.md: Parity

Status: Draft v1 (Prompt 5). Inputs: REQUIREMENTS.md, ARCHITECTURE.md v2.1, DATA_MODEL.md, DESIGN.md, BACKEND_CONTRACT.md, FRONTEND_ARCHITECTURE.md, UI_SLICES.md. Next: Prompt 6 (backend part of each task) and Prompt 7 (UI part with the screenshot loop).

## 1. How to use this plan

- Work **one slice at a time, in the order in section 3**, and one task at a time inside it. Tick the box only when the task's *Done when* line is true on the real stack, not on a mock.
- Every task is 1 to 3 hours. If one is taking much longer, stop and split it, because that means a decision is missing.
- **RISKY** means a design decision may change depending on the result. **NEW** means it uses a technology or pattern you have not used before, so read the official documentation first and expect it to run long.
- Run the `db-kit` suite (84 checks) after any task that touches the database. It must stay green.
- For each task, paste the relevant docs and the task text into Prompt 6 (backend work) or Prompt 7 (UI work).

### Assumptions

- **Weekly hours:** you said "as long as possible", which is not a number. The plan is in hours with calendar projections for several rates in section 8, and **20 hours a week is used as the working assumption** until you log real hours. Re-plan after S0 and S0b (about 77 hours together) using the actual ratio.
- Your strength is React, TypeScript, Next.js and Tailwind, so frontend tasks are estimated with little padding. Fastify, Prisma with raw SQL, pg-boss, webhook signatures, locking and Docker or Caddy are **new to you**, and those tasks are flagged and padded in the realistic figure.
- Estimates include tests and reading every change. They do not include learning a topic from scratch, which is why NEW tasks carry the extra margin.
- Order differs slightly from `UI_SLICES.md`: the pure matching core (S4a) is pulled forward, ahead of the screens, because it is the riskiest unknown and needs no UI.

## 2. Summary

| Slice | Name | Tasks | Hours | Hours flagged RISKY or NEW | Risk | Milestone after |
| --- | --- | --- | --- | --- | --- | --- |
| S0 | Walking skeleton (the thinnest vertical) | 15 | 35.5 | 18 | medium | D0 |
| S0b | Architecture spikes (gates) | 15 | 41 | 38 | high | E1 |
| S4a | Matching core (pure domain, no UI) | 10 | 26 | 6 | high | E2 |
| S1 | Sign-in, session and shell | 10 | 25 | 5 | medium |  |
| S2 | Records explorer, record detail and the trail | 10 | 27 | 5 | high | D1 |
| S3 | Imports | 13 | 35.5 | 14 | high |  |
| S4b | Wire the engine: matching runs, exceptions and the matches screens | 8 | 23 | 8.5 | high | D2 |
| S5 | Exceptions queue and detail (read, assign, comment) | 10 | 28.5 | 0 | low |  |
| S6 | Resolve, manual match, unreconcile and concurrency UX | 11 | 29.5 | 9 | high |  |
| S7 | Today (rulers, chase list, health strip) | 6 | 16 | 0 | low | D3 |
| S8 | Webhooks and the Events screen | 9 | 24 | 8.5 | medium |  |
| S9 | Settlement sync and the mock provider API | 6 | 16.5 | 3 | medium |  |
| S10 | Simulator panel | 8 | 23.5 | 3 | medium | D4 |
| S11 | Audit screen and Ops | 6 | 15 | 3 | medium |  |
| S12 | Admin (users, accounts, rules) | 5 | 13.5 | 3 | low |  |
| S13 | Polish and demo readiness | 14 | 36 | 6 | low | D5 |
| **Total** | | **156** | **415.5** | **130** | | |

## 3. Order and dependencies

```mermaid
flowchart LR
  S0[S0 Walking skeleton] --> S0b[S0b Spikes - gates]
  S0b --> S4a[S4a Matching core]
  S0b --> S1[S1 Sign-in and shell]
  S1 --> S2[S2 Records and trail]
  S2 --> S3[S3 Imports]
  S3 --> S4b[S4b Engine wired, matches]
  S4a --> S4b
  S4b --> S5[S5 Exceptions read]
  S5 --> S6[S6 Resolve, match, unreconcile]
  S4b --> S7[S7 Today]
  S5 --> S7
  S4b --> S8[S8 Webhooks and Events]
  S0b --> S8
  S8 --> S9[S9 Settlement sync]
  S9 --> S10[S10 Simulator]
  S4b --> S11[S11 Audit and Ops]
  S1 --> S12[S12 Admin]
  S6 --> S13[S13 Polish]
  S7 --> S13
  S10 --> S13
```

**Build order, in sequence:** S0, S0b, S4a, S1, S2, S3, S4b, S5, S6, S7, S8, S9, S10, S11, S12, S13.

**Why this order.** S0 proves the whole stack with one record. S0b then proves or changes the three riskiest architecture decisions while changing course is cheap. S4a retires the matching-semantics risk with no UI at all. S1 to S3 then make the product usable (sign-in, trails, imports), S4b connects the engine, and the investigator's screens follow. Webhooks, sync and the simulator come after the core story works. Admin and polish are last.

**Gates (do not skip).** Do not start S4b or S8 until S0b has passed. Do not start S5 until S4b's engine reproduces the seed.

## 4. Definition of done (every task, and every slice)

A task is done when the *Done when* line is true **and** the items below hold. A slice is done when all its tasks are done and its demo works.

- [ ] **Works** on the real stack (`docker compose up`), not only against the mock.
- [ ] **Tested:** unit tests for logic, `inject()` tests for routes, integration tests against real PostgreSQL where the database matters, an end-to-end test where the slice has a core flow. The `db-kit` suite is still green. CI is green.
- [ ] **Errors handled:** every failure maps to a problem `code` and to a designed state (DESIGN.md section 6). No blank screen, endless spinner or raw error message.
- [ ] **Authorization verified:** each new route has a test per role (Viewer, Analyst, Admin) for what it allows and denies.
- [ ] **Audit correct:** every state change writes its audit row in the same transaction, and a test asserts the row's actor, before, after and reason.
- [ ] **No console errors or warnings** in the browser or the server logs during the flow.
- [ ] **Secrets safe:** nothing secret in the client bundle, `.env.example` updated, no keys in the repo.
- [ ] **Accessible:** axe clean in light and dark at 360 and 1280, visible focus, keyboard operable, trail and status have text equivalents.
- [ ] **On design:** tokens only, ₦ renders in the intended font, none of the banned list, the sleekness checklist items for the screens touched.
- [ ] **Performance noted:** new queries have an `EXPLAIN` note, routes were checked for bundle size.
- [ ] **Documented:** an ADR for any real decision, open items in the docs closed or reassigned, README updated if setup changed.
- [ ] **Committed** with a clear one-line message, and the slice branch merged only when the slice demo works.

## 5. Slices and tasks

Legend: **RISKY** = a decision may change; **NEW** = new to you; hours are for one developer. `Needs` lists task or slice dependencies.

### S0. Walking skeleton (the thinnest vertical)

**Goal.** One real record travels from the database through the Fastify API to a Next.js page, with one `docker compose up`. Scaffolding, CI and the design foundations come with it, but every piece is exercised by that one path.

**Demo.** D0: seeded records on a page, served from Postgres through the API and Next.js behind one origin.  
**Depends on.** nothing  
**Slice estimate.** 35.5 hours across 15 tasks.

- [x] **T0.1. Monorepo scaffold** (2h)
  - Build: pnpm workspaces (`apps/web`, `apps/api`, `apps/worker`, `packages/*`), TypeScript strict, ESM everywhere, ESLint with boundary rules (tested in `tools/lint`), Prettier. Done in ADR 0001.
  - Done when: `pnpm -r typecheck` passes. Lint fails if `apps/web` imports `db`, `application` or `domain`.
  - Needs: -
- [x] **T0.2. Postgres in Compose with roles** (2h)
  - Build: Compose service for PostgreSQL 17 with a volume and an init step that runs migration 0001 (roles, extensions) and creates a dev LOGIN role for each group role (see ADR 0002).
  - Done when: `docker compose up db` is healthy and `recon_owner`, `recon_api`, `recon_worker`, `recon_readonly` exist.
  - Needs: T0.1
- [x] **T0.3. Prisma 7 setup** (3h) **RISKY** **NEW**
  - Build: Install Prisma 7 explicitly (not the default tag), `prisma.config.ts`, `@prisma/adapter-pg`, explicit client output path, `DATABASE_URL` (as `recon_api_login`) and `MIGRATION_DATABASE_URL` for the owner role (`recon_owner_login`, then `SET ROLE recon_owner`). Done in ADR 0003.
  - Done when: `prisma validate` and `prisma generate` succeed and a script (`pnpm db:check`) connects as `recon_api_login` (a member of `recon_api`).
  - Needs: T0.2
- [x] **T0.4. Apply the db-kit SQL through Prisma migrations** (3h) **RISKY** **NEW**
  - Build: SQL-first: hand-made migration folders (no shadow database: `migrate dev --create-only` needs one and the owner login cannot create databases) holding db-kit 0002 to 0013 unchanged, plus a placeholder migration for the Better Auth tables that T0b.3 replaces, applied with `prisma migrate deploy`; then `prisma db pull` to produce the models. Test what `prisma migrate diff` does with partial indexes, CHECKs, triggers and generated columns (the experiments are in `docs/prisma-drift.md`).
  - Done when: The db-kit suite (84 checks) passes on the Prisma-built database (`pnpm db:suite`). A written note (`docs/prisma-drift.md`) records exactly how drift is detected and what Prisma ignores.
  - Needs: T0.3
- [x] **T0.5. CI pipeline** (2.5h)
  - Build: GitHub Actions: install, lint, type-check, unit tests, and, on the Compose Postgres (a `services:` container cannot run the init scripts, ADR 0005), the db-kit suite and `prisma migrate diff --exit-code`.
  - Done when: A push runs everything and goes green. The db-kit suite (84 checks) and the drift check run in CI.
  - Needs: T0.4
- [x] **T0.6. Fastify skeleton** (3h) **NEW**
  - Build: App factory, plugins for correlation id (`X-Correlation-Id`), Pino logging, the problem+json error handler, Helmet, `/healthz` and `/readyz` (root paths, not under `/api/v1`; ADR 0006).
  - Done when: `inject()` tests: health ok, unknown route returns problem+json with a `code`, correlation id echoed.
  - Needs: T0.1
- [x] **T0.7. Contracts package, first schemas** (2h)
  - Build: Zod schemas for Money (decimal-string minor), Problem, pagination, and the record list item. Error code constants. Done in ADR 0007
  - Done when: The API and web both import the same schema. A test rejects a float amount.
  - Needs: T0.1
- [x] **T0.8. `GET /records` (minimal, dev-only unauthenticated)** (3h) **NEW**
  - Build: Keyset pagination over `source_record` through a repository. Temporary `ALLOW_UNAUTHENTICATED_DEV=true` bypass that logs a warning and is off by default. Done in ADR 0008.
  - Done when: Returns the 29 seeded records with money as strings. `inject()` test. A test proves it is refused when the flag is off.
  - Needs: T0.4, T0.6, T0.7
- [x] **T0.9. Next.js skeleton with tokens** (3h)
  - Build: Next.js 16 app, Tailwind v4 with the DESIGN.md tokens and `@theme inline` mapping, fonts with `latin` and `latin-ext`, theme cookie and no-flash script, `<Icon>` wrapper over Phosphor. Done in ADR 0009.
  - Done when: Light and dark switch with no flash. Fonts load. One Phosphor icon renders through the wrapper.
  - Needs: T0.1
- [x] **T0.10. Glyph page and Money component** (2h)
  - Build: Dev-only `/dev/glyphs` page and the `<Money>` component (BigInt, dimmed kobo, parentheses negatives, right-aligned, copy). Done in ADR 0010.
  - Done when: `₦1,234,567.89` renders in all three families. Each ₦ is drawn by its own family (Rendered Fonts), and a test fails if any font call loses `latin-ext`. Money unit tests pass.
  - Needs: T0.9
- [x] **T0.11. Typed API client with two fetchers** (2h) **NEW**
  - Build: `createApi`, `serverApi` (forwards cookie and correlation id from `next/headers`), `browserApi`, `ApiError` mapping from problem+json, dev-only response validation. Done in ADR 0011.
  - Done when: Unit tests for error mapping. `cookies()` and `headers()` async behaviour confirmed in the installed Next version.
  - Needs: T0.7, T0.9
- [x] **T0.12. Records page (plain table)** (2h)
  - Build: A Server Component fetches `GET /records` through the API and renders a semantic table with `<Money>`. Done in ADR 0012.
  - Done when: Shows the 29 seeded records through the real stack.
  - Needs: T0.8, T0.10, T0.11
- [x] **T0.13. Caddy single origin** (2h) **NEW**
  - Build: Compose service for Caddy: `/api/*` to the API, everything else to web. Dev rewrite as an alternative. Done in ADR 0013.
  - Done when: One URL serves the page and the API. No CORS configuration anywhere.
  - Needs: T0.6, T0.9
- [x] **T0.14. Mock mode skeleton** (2h)
  - Build: `API_MODE=mock` swaps in a mock implementation backed by fixtures derived from `seed_dev.sql`, with a `?scenario=` switch (`ok`, `empty`, `error`, `slow`). Done in ADR 0014.
  - Done when: The records page renders from the mock with the API stopped, and shows the empty and error scenarios.
  - Needs: T0.11
- [x] **T0.15. Worker skeleton with heartbeat** (2h) **NEW**
  - Build: Node process that connects, writes `worker_heartbeat` every 10s, and shuts down gracefully on SIGTERM. Done in ADR 0015.
  - Done when: Heartbeat row updates while running. SIGTERM exits cleanly in under 5 seconds.
  - Needs: T0.4

### S0b. Architecture spikes (gates)

**Goal.** Prove or change the three riskiest parts of the architecture before building on them, using the spike definitions in ARCHITECTURE.md section 9.

**Demo.** E1: three written RESULT.md files and ADRs, with pinned versions and decisions recorded in ARCHITECTURE.md.  
**Depends on.** S0  
**Slice estimate.** 41 hours across 15 tasks.

- [x] **T0b.1. Spike 3A: raw-body HMAC** (3h) **RISKY** **NEW**
  - Build: A webhook plugin with a scoped Buffer parser. Implement Paystack's current `Paystack-Signature` scheme (`t=`, one or more `v1=<kid>:<hex>`, HMAC-SHA512 over `t.` plus the raw body, 300-second tolerance, a list of signing secrets for rotation) and the deprecated `X-Paystack-Signature` as a fallback. Valid passes, one changed byte fails, a timestamp outside 300 seconds fails, two `v1` entries are accepted if either matches, a re-serialized body mismatches, other routes still parse JSON, oversize bodies are rejected, duplicates return 200. Done in ADR 0016 (part 3A), evidence in `spikes/spike-3-fastify/RESULT.md`.
  - Done when: Scenarios 1 and 2 pass as `inject()` tests.
  - Needs: S0
- [x] **T0b.2. Spike 3B: Better Auth in Fastify** (3h) **RISKY** **NEW**
  - Build: Mount Better Auth with the documented catch-all pattern and `@better-auth/prisma-adapter` on Prisma 7. Sign in, get the cookie, call a protected route through `auth.api.getSession`. Done in ADR 0016 (part 3B), evidence in `spikes/spike-3-fastify/RESULT.md`.
  - Done when: Scenario 3 core works. Logout invalidates server-side. Exact versions recorded.
  - Needs: S0
- [x] **T0b.3. Spike 3C: roles, base path, rate limit** (3h) **RISKY** **NEW**
  - Build: Find out how to store and enforce `role` and `isActive`, whether the base path can move, how the body reaches `auth.handler` after Fastify parsed it, and Better Auth rate limiting versus `@fastify/rate-limit`. Compare generated column names with the db-kit stub. Done in ADR 0016 (part 3C), evidence in `spikes/spike-3-fastify/RESULT.md`.
  - Done when: Written answers for each unknown. Migration 0003 and the grants match the real generated tables. The placeholder auth migration (`20261204000025_auth_placeholder`) is replaced by a follow-up migration with the real generated tables, and `pnpm db:suite` still reports 84 passed.
  - Needs: T0b.2
- [x] **T0b.4. Spike 3D: single origin and Next forwarding** (2.5h) **NEW**
  - Build: Caddy in front, a Next server component forwards the `cookie` header to `/me`. Done in ADR 0016 (part 3D), evidence in `spikes/spike-3-fastify/RESULT.md`.
  - Done when: Anonymous requests are rejected by the API (not just redirected by Next). Scenarios 4 and 5 pass.
  - Needs: T0b.2, T0.13
- [x] **T0b.5. Spike 3E: contracts, uploads, tests** (3h) **NEW**
  - Build: One route with Zod request and response schemas from `packages/contracts` and the Zod type provider, problem details with a stable `code`, generated OpenAPI, `@fastify/multipart` limits. Done in ADR 0016 (part 3E), evidence in `spikes/spike-3-fastify/RESULT.md`.
  - Done when: Scenarios 6 to 8 pass. Compatible versions of Fastify, the type provider and Zod recorded.
  - Needs: T0.6, T0.7
- [x] **T0b.6. Spike 3F: proxy details and real signed fixtures** (3h) **NEW**
  - Build: Login rate limit keyed by client IP behind Caddy and Secure cookies behind TLS termination. Open free Paystack and Flutterwave test accounts (see WEEK1_SETUP.md), expose the capture endpoint through a tunnel, generate a Paystack test webhook signing secret, and capture real signed webhooks as byte-exact fixtures. Done in ADR 0016 (part 3F), evidence in `spikes/spike-3-fastify/RESULT.md`.
  - Done when: Scenarios 9 and 10 pass. Open questions answered: the Paystack `t.` plus raw-body construction and 300-second window verified on a real capture (including a rotation overlap), the Flutterwave v4 HMAC documentation conflict, and the real dedupe identifiers. Captures are written byte-exact by a small capture endpoint, not copied from a web page.
  - Needs: T0b.1, T0.13
- [x] **T0b.7. Spike 1: harness and strategy 1** (3h) **RISKY** **NEW**
  - Build: Minimal tables and the `(source_record_id, leg)` partial unique index, a harness spawning N worker processes trying overlapping matches, strategy 1 (ordered `FOR UPDATE` plus re-check).
  - Done when: Zero double matches over 10,000 attempts with 2, 4, 8 and 16 workers. Deadlocks are caught and retried.
  - Needs: S0
- [x] **T0b.8. Spike 1: other strategies and decision** (3h) **RISKY**
  - Build: Strategies 2 to 5 (optimistic, serializable with retry, index only, advisory locks), measurements, `RESULT.md` and an ADR. Done in ADR 0017 (strategy 1 chosen, advisory locks the fallback), evidence in `spikes/spike-1-concurrency/RESULT.md`.
  - Done when: The chosen strategy is recorded with throughput and retry numbers.
  - Needs: T0b.7
- [x] **T0b.9. Spike 2A: pg-boss with Prisma, atomic enqueue** (3h) **RISKY** **NEW**
  - Build: Enqueue inside `prisma.$transaction` with `fromPrisma(tx)`. Test commit and rollback. Done in `spikes/spike-2-queue` (evidence and exact versions in its `RESULT.md`; the Spike 2 ADR is ADR 0018, T0b.12).
  - Done when: Rollback leaves neither the row nor the job. Commit leaves both.
  - Needs: S0
- [x] **T0b.10. Spike 2B: crash, retry, dead letter, duplicates** (3h) **RISKY** **NEW**
  - Build: SIGKILL mid-job, retries with backoff, dead-letter arrival and manual requeue, singleton keys for duplicate enqueue. Done in `spikes/spike-2-queue` (evidence in its `RESULT.md`, part 2B; the Spike 2 ADR is ADR 0018, T0b.12).
  - Done when: Scenarios 3 to 5 pass. No lost job, no duplicated effect.
  - Needs: T0b.9
- [x] **T0b.11. Spike 2C: worker modes, pools, privileges** (3h) **RISKY** **NEW**
  - Build: Confirm a transactional worker does not enlist Prisma writes, API in send-only mode, separate pools, a 200-request webhook burst, the privileged migration plan (who owns the schema, what each runtime role may do), job state names and the queue-stats source. Done in `spikes/spike-2-queue` (evidence in its `RESULT.md`, part 2C; the Spike 2 ADR is ADR 0018, T0b.12).
  - Done when: Scenarios 6, 7 and 9 pass. State names and stats approach recorded for `/ops/jobs`.
  - Needs: T0b.10
- [x] **T0b.12. Spike 2D: outbox comparison and decision** (3h) **RISKY**
  - Build: Minimal outbox with a `SKIP LOCKED` relay. Run scenarios 2 to 4. Compare lines of code and failure modes left to you. Done in ADR 0018 (pg-boss with transactional enqueue chosen, the outbox plus pg-boss relay the built and tested fallback; Accepted after the author's run on the project stack), evidence in `spikes/spike-2-queue/RESULT.md`, part 2D.
  - Done when: ADR chooses pg-boss with transactional enqueue or the outbox, with measurements.
  - Needs: T0b.11
- [x] **T0b.13. Hosting decision note** (1h)
  - Build: Desk check, no deployment. Render's own docs already rule out its free tier (no free background workers, free web services sleep after 15 minutes, free Postgres expires after 30 days). Read the official pages for any other candidate (for example Fly.io, Railway) and the live price of a small always-on VPS in its console, then write the decision: Compose plus a recording as the primary deliverable, and whether to pay for a small VPS for a live demo.
  - Done when: A one-page note with each claim linked to the host's own page and the date read. Live demo decision recorded.
  - Needs: T0.15
- [x] **T0b.14. Fold results back into the docs** (2h)
  - Build: Update ARCHITECTURE.md decisions, pin every version, resolve the open items in sections 10 of ARCHITECTURE.md and the contract.
  - Done when: Open items closed or re-assigned. No decision in the docs contradicts a spike result.
  - Needs: T0b.1 to T0b.13
- [x] **T0b.15. Move `apps/api` to the Zod type provider** (2.5h) **NEW**
  - Build: Register `fastify-type-provider-zod` and its two compilers on the API, convert `GET /records` to declare its schemas on the route instead of calling `parse` by hand, and change the error plugin as listed in ADR 0016 part 3E (read the provider's validation errors, map `413`, `415` and the multipart codes, send `Connection: close` on `413`, guard the response-serialization check). A request schema that reuses a response object schema is made `.strict()` at the route. The OpenAPI document and page are not part of this task. S1 depends on all of S0b, so this lands before the first auth route. Done 22 Dec 2026 (update notes in ADR 0006, 0008 and 0016). No route takes a body yet, so the float-for-`minor` refusal is proved on a test-only route added to the real app (`apps/api/test/type-provider.test.ts`).
  - Done when: The existing `apps/api` tests pass, changed only where the error shape changed. A float for `minor` and an unknown query parameter are refused through the route with a field error that names them. The records response drops a column the repository returns but the contract does not list. No route in `apps/api` parses its own input by hand.
  - Needs: T0b.5

### S4a. Matching core (pure domain, no UI)

**Goal.** Retire the biggest unknown first: are the matching semantics clear enough to state as data and code? Built as pure TypeScript with a table of scenarios, before any screen depends on it.

**Demo.** E2: a passing scenario table (25 cases including the ₦150 example) with a readable report.  
**Depends on.** S0b  
**Slice estimate.** 26 hours across 10 tasks.

- [ ] **T4a.1. Money and allocation module** (2h)
  - Build: BigInt-safe add, subtract, compare, allocate and tolerance helpers in `domain/money`.
  - Done when: Unit tests including negatives and large values. No floats anywhere.
  - Needs: T0.1
- [ ] **T4a.2. Leg semantics** (2h)
  - Build: Types for records, matches and items, and pure functions computing expected and actual per leg (DATA_MODEL.md section 3).
  - Done when: Unit tests for all three legs including a refund with sign -1.
  - Needs: T4a.1
- [ ] **T4a.3. Scenario table v1** (3h) **RISKY**
  - Build: 25 to 30 scenarios as plain data (inputs, expected matches, expected exceptions): the ₦150 case, batched settlement, partial refund, duplicate charge, late settlement, missing at provider, missing at bank, fee deviation.
  - Done when: Reviewed against DATA_MODEL.md's seed. If a case cannot be stated cleanly, the semantics are rewritten before any engine code.
  - Needs: T4a.2
- [ ] **T4a.4. Candidate generation** (3h)
  - Build: Candidates by reference, amount window and date window from the ruleset.
  - Done when: Scenario inputs yield the expected candidate sets. Windows come from data, not constants.
  - Needs: T4a.3
- [ ] **T4a.5. Scoring and decision** (3h)
  - Build: Confidence from reference equality, amount within tolerance, date proximity and fee-adjusted amount. Auto-apply only when above threshold and unambiguous.
  - Done when: Ambiguous cases become suggestions, not matches. Table tests pass.
  - Needs: T4a.4
- [ ] **T4a.6. Leg 1 engine** (2.5h)
  - Build: One-to-one and duplicate handling between internal and provider records.
  - Done when: Leg 1 scenarios pass.
  - Needs: T4a.5
- [ ] **T4a.7. Leg 2 engine** (3h) **RISKY**
  - Build: Many-to-one batches with fees, refunds as negative items, and settlement net comparison.
  - Done when: Leg 2 scenarios pass, including the partial refund (788,000 - 300,000 = 488,000).
  - Needs: T4a.6
- [ ] **T4a.8. Leg 3 engine** (2.5h)
  - Build: Settlement against bank credit within the window, difference recorded without hiding it.
  - Done when: Leg 3 scenarios pass, including the 150.00 naira shortfall.
  - Needs: T4a.7
- [ ] **T4a.9. Exception derivation** (3h)
  - Build: A pure function producing category, difference, summary and deterministic dedupe key per unresolved case.
  - Done when: Dedupe keys are stable across runs. Every exception category has a scenario.
  - Needs: T4a.8
- [ ] **T4a.10. Property tests** (2h)
  - Build: Determinism, input-order independence, and no record in two matches within a leg.
  - Done when: Property tests pass over generated inputs.
  - Needs: T4a.9

### S1. Sign-in, session and shell

**Goal.** A real user can sign in, sees only what their role allows, and the app has its permanent frame.

**Demo.** Part of D1.  
**Depends on.** S0, S0b (Spike 3)  
**Slice estimate.** 25 hours across 10 tasks.

- [ ] **T1.1. Better Auth production wiring** (3h) **NEW**
  - Build: Config, Prisma adapter, trusted origin and base URL, cookie flags, per the spike. From Spike 3 (ADR 0016): copy `fetch-bridge.ts` and `auth-plugin.ts` from the spike, do not import them; `secureCookies: true`, read the cookie through `sessionCookieName`, set `TRUST_PROXY` by address, set `disableSignUp`; keep `session.cookieCache` off; decide whether `get-session` stays reachable.
  - Done when: Sign in and out work. Cookie is `HttpOnly`, `Secure` behind TLS, `SameSite=Lax`. No token in browser storage.
  - Needs: T0b.2, T0b.3
- [ ] **T1.2. Remove the dev bypass and add the authorization policy** (3h)
  - Build: Delete `ALLOW_UNAUTHENTICATED_DEV`. Authentication hook builds an `Actor`. A single `authorize(actor, action, resource)` policy table.
  - Done when: A test fails if the bypass exists. Policy unit tests cover the role matrix in DATA_MODEL.md section 5.1.
  - Needs: T1.1
- [ ] **T1.3. `GET /me` and deactivation** (2h)
  - Build: Return id, name, email, role and `permissions`. Refuse users with `isActive = false`. Map Fastify's own body errors on the auth routes to the contract's codes (ADR 0016, 3C).
  - Done when: A cookie from a user deactivated afterwards fails on the next request.
  - Needs: T1.2
- [ ] **T1.4. Rate limit and auth tests** (2.5h)
  - Build: Login rate limit and `inject()` tests for API-level checks 1 to 4 (DATA_MODEL.md 9.2). Sets the real limit figures, and runs sign-in through a real server as well as `inject()`.
  - Done when: 401, 403, deactivated and rate-limited paths tested.
  - Needs: T1.3
- [ ] **T1.5. Sign-in page** (3h)
  - Build: Form with React Hook Form and the shared schema. States: invalid credentials, rate limited, deactivated, session-ended notice.
  - Done when: `@hookform/resolvers` and Zod versions confirmed compatible. Errors read from problem `code`.
  - Needs: T1.1
- [ ] **T1.6. App shell** (3h)
  - Build: Index tabs filtered by role, account menu, theme toggle (the control exists since T0.9; place it in the shell), receipt strip host.
  - Done when: A Viewer sees no mutating entry points. Admin tools are hidden for non-admins.
  - Needs: T1.3, T0.9
- [ ] **T1.7. Error, 403, 404 and offline** (2.5h)
  - Build: `error.tsx`, `forbidden`, `not-found`, the offline strip and the `ApiError` to UI mapper.
  - Done when: A 401 returns to sign-in with the notice and back to the same page. A 403 names the role needed.
  - Needs: T1.6
- [ ] **T1.8. Seed users script** (1.5h)
  - Build: Create Admin, two Analysts and a Viewer through Better Auth from environment values.
  - Done when: Script is repeatable and uses no real emails.
  - Needs: T1.1
- [ ] **T1.9. CSP and the proxy or middleware file** (2h) **NEW**
  - Build: Decide the nonce strategy, confirm the Next 16 file convention, redirect unauthenticated users for UX only. Behind TLS the session cookie is `__Secure-better-auth.session_token`.
  - Done when: Decision recorded. Headers present. The API still enforces.
  - Needs: T1.6
- [ ] **T1.10. Accessibility harness** (2.5h)
  - Build: Playwright with axe on sign-in and the shell, light and dark, 360 and 1280.
  - Done when: Zero violations on those states. Harness reused by later slices.
  - Needs: T1.6

### S2. Records explorer, record detail and the trail

**Goal.** Browse every record with its trail, so a broken trail is visible at a glance.

**Demo.** D1: sign in and browse seeded records with trails.  
**Depends on.** S1  
**Slice estimate.** 27 hours across 10 tasks.

- [ ] **T2.1. Trail derivation (payments)** (3h) **RISKY**
  - Build: SQL with lateral joins deriving link states for internal and provider payments (BACKEND_CONTRACT.md section 4).
  - Done when: Correct on the seed's clean path, the 150.00 shortfall, batched settlement and duplicate charge.
  - Needs: S1
- [ ] **T2.2. Trail derivation (settlement, bank, refunds)** (3h)
  - Build: Remaining kinds plus the one-sentence `summary`.
  - Done when: Unit tests for all kinds and states including `unreached`.
  - Needs: T2.1
- [ ] **T2.3. 100k dataset and benchmark** (2.5h)
  - Build: Generator for 120k records with about 108k active items and a repeatable benchmark query and the unfiltered newest-first list query (source_record_list leads with kind, ADR 0008).
  - Done when: Benchmark script prints p50 and p95 for the trail query.
  - Needs: T2.1
- [ ] **T2.4. `GET /records` full** (3h)
  - Build: Filters, keyset cursors, voided modes, trail on every item.
  - Done when: `inject()` tests for each filter and cursor behaviour.
  - Needs: T2.2
- [ ] **T2.5. Record detail and history endpoints** (2.5h)
  - Build: `GET /records/{id}` and `/history`, with matches and exceptions involved.
  - Done when: Never returns raw provider payloads. Tests included.
  - Needs: T2.4
- [ ] **T2.6. Trail component** (3h)
  - Build: xs, sm and lg sizes, shapes for each state, accessible sentence, accessible text in tables.
  - Done when: Component tests by role and label. Looks right at 8px in light and dark.
  - Needs: T0.9
- [ ] **T2.7. Records page** (3h)
  - Build: Source tabs, filter form driven by the URL, keyset pagination links, voided toggle, compact density.
  - Done when: Filters and cursors survive reload and sharing.
  - Needs: T2.4, T2.6
- [ ] **T2.8. Record detail page** (2.5h)
  - Build: Facts, matches, history, large trail, drawer through `?record=`.
  - Done when: Voided record shows struck text and reason.
  - Needs: T2.5, T2.6
- [ ] **T2.9. Responsive and state pages** (2.5h)
  - Build: Statement cards at 360, empty, filtered-empty, error and partial states, `/dev/states` entries.
  - Done when: All states visible without staging them. Works at 360, 768, 1280.
  - Needs: T2.7
- [ ] **T2.10. Meet the trail latency target** (2h) **RISKY**
  - Build: Measure at 100k and apply the fallback if needed (compute only visible columns, cache, or precompute).
  - Done when: p95 under 200ms for a page of 50, or the fallback applied and recorded.
  - Needs: T2.3, T2.4

### S3. Imports

**Goal.** Get real files into the system with honest feedback about every row.

**Demo.** Part of D2: upload a statement and see records appear.  
**Depends on.** S1, S0b (Spike 2)  
**Slice estimate.** 35.5 hours across 13 tasks.

- [ ] **T3.1. Streaming CSV and JSON parser** (3h) **NEW**
  - Build: Parse in a stream with row and size limits.
  - Done when: Unit tests: quoted fields, bad rows, empty file, very long lines.
  - Needs: S1
- [ ] **T3.2. Column mapping model** (2.5h)
  - Build: Mapping schema, suggestion heuristics, validation of required fields.
  - Done when: Required columns unmapped returns `IMPORT_MAPPING_INVALID`.
  - Needs: T3.1
- [ ] **T3.3. `POST /imports/preview`** (3h) **NEW**
  - Build: Multipart with limits, sample rows, suggested mapping, issues.
  - Done when: Nothing stored. Wrong type returns 415 and oversize 413.
  - Needs: T3.2
- [ ] **T3.4. Adapter interface and Paystack normalizer** (3h)
  - Build: Provider adapter contract and the Paystack mapping (minor-unit parsing, natural key). Spike 3: Paystack `data.amount` is kobo; Flutterwave v4 `data.amount` is naira.
  - Done when: Fixture tests. Units verified in the sandbox.
  - Needs: T3.2
- [ ] **T3.5. Bank statement normalizer** (2.5h)
  - Build: Natural key from content hash plus occurrence index.
  - Done when: Two identical lines on one day both import.
  - Needs: T3.2
- [ ] **T3.6. `POST /imports`** (3h) **RISKY**
  - Build: Store the file, create the batch, enqueue in the same transaction, content-hash duplicate detection. Includes the production pg-boss migration, which no earlier task covers: owner-run install with `createSchema: false`, queue creation and runtime grants (ARCHITECTURE.md 3.6 and 3.7), plus `expireInSeconds`, the supervisor interval and pool sizes. Split it if it passes 1.5 times the estimate.
  - Done when: `DUPLICATE_FILE` carries the earlier import's reference. Rollback leaves no job.
  - Needs: T3.3, S0b
- [ ] **T3.7. Import worker job in chunks** (3h) **RISKY**
  - Build: Short idempotent chunks, per-row outcomes, progress updates.
  - Done when: Killing the worker mid-import and restarting finishes with no duplicates.
  - Needs: T3.6, T3.4, T3.5
- [ ] **T3.8. Import endpoints and void** (3h)
  - Build: List, detail, rows, and void with `RECORD_HAS_ACTIVE_MATCH`.
  - Done when: Void lists blocking matches. Same file re-importable after void.
  - Needs: T3.7
- [ ] **T3.9. Imports pages, wizard part 1** (3h)
  - Build: History list and wizard steps account, file, mapping.
  - Done when: Keyboard operable. Errors from problem codes.
  - Needs: T3.3
- [ ] **T3.10. Wizard part 2** (2.5h)
  - Build: Preview and confirm steps, error states.
  - Done when: Duplicate file shows the exact message from DESIGN.md section 8.
  - Needs: T3.9
- [ ] **T3.11. Import detail page** (3h)
  - Build: Progress island polling every 2s, `aria-live`, per-row results table.
  - Done when: Polling stops at a final status. Rejected rows list reasons.
  - Needs: T3.8
- [ ] **T3.12. 50k rows and large uploads** (2h) **RISKY**
  - Build: Load test through the proxy and dev rewrite.
  - Done when: 50,000 rows import with visible progress and no UI blocking.
  - Needs: T3.7
- [ ] **T3.13. Import end-to-end test** (2h)
  - Build: Playwright flow upload to detail.
  - Done when: Passes in CI.
  - Needs: T3.11

### S4b. Wire the engine: matching runs, exceptions and the matches screens

**Goal.** The engine runs against real data, writes matches and exceptions safely, and the results are visible.

**Demo.** Part of D2: import a file and watch matches and exceptions appear.  
**Depends on.** S4a, S3  
**Slice estimate.** 23 hours across 8 tasks.

- [ ] **T4b.1. Matching run model** (3h)
  - Build: `matching_run` lifecycle, scope, resume, ruleset loading.
  - Done when: A run records counts and status and resumes after interruption.
  - Needs: S4a
- [ ] **T4b.2. Persist matches safely** (3h) **RISKY**
  - Build: `application` use case: lock in id order per Spike 1, re-check, insert match and items, write the audit row in the same transaction. Per ADR 0017: set `lock_timeout` below Prisma's transaction timeout, classify `40001` in both Prisma error shapes and `55P03`, and treat a `create` that resolves `null` as a failure.
  - Done when: Audit guard satisfied. Double-match impossible even if locking is removed (the index).
  - Needs: T4b.1, T0b.8
- [ ] **T4b.3. Raise exceptions** (3h)
  - Build: Create exceptions with deterministic dedupe keys and `exception_record` evidence.
  - Done when: Re-running a run creates no duplicate open exceptions.
  - Needs: T4b.2
- [ ] **T4b.4. `run-matching` job** (3h) **RISKY**
  - Build: Triggered after imports and on demand, chunked and idempotent.
  - Done when: Killing the worker mid-run and restarting produces the same final state.
  - Needs: T4b.3
- [ ] **T4b.5. Concurrency test on real code** (2.5h) **RISKY**
  - Build: 20 concurrent runs and manual attempts through the real use cases, including requests for the same records in opposite orders and a run with the unique index dropped (strategy 1 alone must hold, as in ADR 0017).
  - Done when: Exactly one winner per record and leg, no orphans.
  - Needs: T4b.4
- [ ] **T4b.6. Matches endpoints** (3h)
  - Build: `GET /matches` and `GET /matches/{id}`.
  - Done when: Detail returns items by side with sign, expected, actual, difference.
  - Needs: T4b.2
- [ ] **T4b.7. Matches pages** (3h)
  - Build: List with filters and the difference-not-zero view, detail as a statement with a double rule.
  - Done when: Zero difference renders muted, non-zero in the danger colour (negative in parentheses, positive with a plus).
  - Needs: T4b.6
- [ ] **T4b.8. Engine reproduces the seed** (2.5h)
  - Build: Feed the seed's raw records to the engine and compare with the seeded matches and exceptions.
  - Done when: Output equals the seed.
  - Needs: T4b.4

### S5. Exceptions queue and detail (read, assign, comment)

**Goal.** The investigator's workspace: see what is wrong, who owns it, and what has happened.

**Demo.** Part of D3.  
**Depends on.** S4b  
**Slice estimate.** 28.5 hours across 10 tasks.

- [ ] **T5.1. `GET /exceptions` and summary** (3h)
  - Build: Filters, ordering by priority then age, trail on items, tab counts.
  - Done when: `inject()` tests per filter. `me` and `none` assignee filters work.
  - Needs: S4b
- [ ] **T5.2. `GET /exceptions/{id}`** (2.5h)
  - Build: Summary, evidence with trails, linked match, `version`.
  - Done when: Evidence rows link to records.
  - Needs: T5.1
- [ ] **T5.3. Timeline endpoint and sentence mapping** (3h)
  - Build: Merge audit entries and comments, keyset, and the shared action-to-sentence table in `contracts`.
  - Done when: Unknown actions fall back to the raw code. Mapping unit-tested.
  - Needs: T5.2
- [ ] **T5.4. Assign, status and comments** (3h)
  - Build: Endpoints with `expectedVersion`, valid transitions, audit rows.
  - Done when: `VERSION_CONFLICT` returns the current resource. Invalid transitions rejected.
  - Needs: T5.2
- [ ] **T5.5. Exceptions list page** (3h)
  - Build: Views (open, mine, unassigned, overdue), filters, trail rows, inbox-zero state.
  - Done when: "Nothing to chase." appears when empty.
  - Needs: T5.1
- [ ] **T5.6. Exception detail page** (3h)
  - Build: Header, evidence, timeline.
  - Done when: Absolute WAT times everywhere.
  - Needs: T5.2, T5.3
- [ ] **T5.7. Money trail component** (3h)
  - Build: Large trail with stage amounts, draw animation stopping at the first break, double-rule difference.
  - Done when: Reduced motion shows it complete. Aria sentence correct.
  - Needs: T2.6
- [ ] **T5.8. Assign, status and comment islands** (3h)
  - Build: Menu, control and form with mutation error mapping.
  - Done when: Receipt strip confirms each action.
  - Needs: T5.4, T5.6
- [ ] **T5.9. Conflict banner and two-session test** (3h)
  - Build: Banner that keeps unsaved text, and a Playwright test with two sessions.
  - Done when: The second session sees the conflict banner, nothing is overwritten.
  - Needs: T5.8
- [ ] **T5.10. Viewer and accessibility checks** (2h)
  - Build: API-level checks 2, 6 and 7, plus axe on both screens.
  - Done when: Viewer sees no action buttons. Zero axe violations.
  - Needs: T5.9

### S6. Resolve, manual match, unreconcile and concurrency UX

**Goal.** Take decisive action, safely, and see exactly what it did.

**Demo.** Part of D3: the core story end to end.  
**Depends on.** S5  
**Slice estimate.** 29.5 hours across 11 tasks.

- [ ] **T6.1. `POST /matches` (manual)** (3h) **RISKY**
  - Build: Leg semantics, validations, `RECORD_ALREADY_MATCHED`, reason required, optional exception link.
  - Done when: A difference is allowed and returned. Conflicts return the offending records.
  - Needs: S5
- [ ] **T6.2. `POST /matches/{id}/reverse` with dry run** (3h)
  - Build: Reverse with effects, `?dryRun=true` returning what would change.
  - Done when: Dry run changes nothing and equals the real effects.
  - Needs: T6.1
- [ ] **T6.3. Resolve and reopen** (2.5h)
  - Build: Endpoints with transition rules and required notes.
  - Done when: `matched_manually` requires a match. Resolved to open increments `reopenedCount`.
  - Needs: T6.1
- [ ] **T6.4. Idempotency-Key handling** (3h) **NEW**
  - Build: Store, replay and reuse-error behaviour over `idempotency_key`.
  - Done when: Same key and body replays. Same key with a different body returns the error.
  - Needs: T6.1
- [ ] **T6.5. Audit content assertions** (2h)
  - Build: Tests asserting actor, before, after and reason for every use case so far.
  - Done when: API-level check 15 passes.
  - Needs: T6.3
- [ ] **T6.6. Manual match builder** (3h)
  - Build: Selection UI, running totals against expected, reason field.
  - Done when: Totals update as records are added or removed.
  - Needs: T6.1
- [ ] **T6.7. Builder error states** (2h)
  - Build: Already matched, voided, kind mismatch, offline.
  - Done when: Offending rows highlighted, sheet stays open.
  - Needs: T6.6
- [ ] **T6.8. Consequence sheet and unreconcile** (3h)
  - Build: Sheet driven by the dry run, required reason, verb-labelled button.
  - Done when: Lists exactly the records freed and exceptions reopened.
  - Needs: T6.2
- [ ] **T6.9. Resolve and reopen sheets** (2.5h)
  - Build: Resolution type, signed-note reason field.
  - Done when: Resolving without a note shows a field error.
  - Needs: T6.3
- [ ] **T6.10. Settle motion, stamps, receipt strip** (2.5h)
  - Build: Settle on match applied, RESOLVED and REVERSED stamps, receipt with audit link.
  - Done when: Motion respects reduced motion.
  - Needs: T6.8
- [ ] **T6.11. Race test across two sessions** (3h) **RISKY**
  - Build: Playwright: two sessions match the same record, and an unreconcile flow.
  - Done when: One success and one clear "Your match was not applied."
  - Needs: T6.7, T6.8

### S7. Today (rulers, chase list, health strip)

**Goal.** The first screen after sign-in tells the truth about where the three sources disagree.

**Demo.** Part of D3.  
**Depends on.** S4b, S5  
**Slice estimate.** 16 hours across 6 tasks.

- [ ] **T7.1. Dashboard summary endpoint** (3h)
  - Build: The tested ruler query, exception counts and ageing, the chase list.
  - Done when: On the seed, leg 3 is agreed 1,916,250, disputed 985,000, waiting 591,000 kobo.
  - Needs: S4b, S5
- [ ] **T7.2. Health endpoint** (2h)
  - Build: `/ops/health` from the worker heartbeat, sync state and job counts.
  - Done when: Worker reported down after 30s without a heartbeat.
  - Needs: T0.15
- [ ] **T7.3. Ruler component** (3h)
  - Build: Solid, hatched and outlined segments with a hidden table of the numbers.
  - Done when: Non-zero segments have a 3px minimum. Component tests.
  - Needs: T0.9
- [ ] **T7.4. Today page** (3h)
  - Build: Headline, three rulers, chase list.
  - Done when: The three rulers are never summed.
  - Needs: T7.1, T7.3
- [ ] **T7.5. Health strip and auto refresh** (3h)
  - Build: Polling island, stale-sync and worker-down strips, `AutoRefresh` every 30s while visible.
  - Done when: Stopping the worker shows the strip within 40 seconds.
  - Needs: T7.2
- [ ] **T7.6. Today states** (2h)
  - Build: No data, partial, all-clear states and the seed-total acceptance test.
  - Done when: "Nothing to chase." in the all-clear state.
  - Needs: T7.4

### S8. Webhooks and the Events screen

**Goal.** Provider events arrive safely: verified, deduplicated, order-tolerant and visible.

**Demo.** Part of D4.  
**Depends on.** S0b (Spike 3), S4b  
**Slice estimate.** 24 hours across 9 tasks.

- [ ] **T8.1. Production webhook plugin** (3h) **NEW**
  - Build: Provider registry, body limit, 200 semantics, scoped raw-body parser from the spike. Start from `paystack-signature.ts` and `webhook-plugin.ts` (Flutterwave: `flutterwave-signature.ts`, v4 first) in `spikes/spike-3-fastify/src/`, copied into `apps/api`, not imported, and test against the real fixtures.
  - Done when: Unknown provider 404, bad signature 401, oversize 413.
  - Needs: S0b
- [ ] **T8.2. Paystack verification and dedupe key** (2.5h) **NEW**
  - Build: Production `Paystack-Signature` verification (multi-secret list from `PAYSTACK_WEBHOOK_SIGNING_SECRETS`, 300-second window, any matching `v1` accepted) with the legacy `X-Paystack-Signature` as a fallback, and dedupe key extraction, proven with the real fixtures. Paystack's key is SHA-256 of the raw body until a failure retry is seen. Choose the Flutterwave key after capturing a second v4 event, and record how `svix-id` and `svix-timestamp` behave.
  - Done when: The real fixture verifies, one changed byte fails, a stale timestamp fails, a rotation fixture with two signatures passes if either secret matches, and a resent event is absorbed by the dedupe key even though its signature differs.
  - Needs: T8.1
- [ ] **T8.3. Ingest in one transaction** (2.5h)
  - Build: Insert `provider_event` and raw body and enqueue the job together.
  - Done when: Rollback leaves nothing. Duplicate returns 200 with no new row.
  - Needs: T8.2
- [ ] **T8.4. Projection worker** (3h) **RISKY**
  - Build: Fold events into `provider_transaction` with a monotonic state machine.
  - Done when: Out-of-order inputs converge to the in-order result.
  - Needs: T8.3
- [ ] **T8.5. Parked refunds** (2.5h)
  - Build: `awaiting_dependency` handling and re-apply on parent arrival.
  - Done when: A refund arriving first is applied after its charge.
  - Needs: T8.4
- [ ] **T8.6. Projection to records** (2.5h)
  - Build: Create `source_record` when a transaction reaches a final status.
  - Done when: One record per provider transaction (unique link).
  - Needs: T8.4
- [ ] **T8.7. Convergence property test** (2.5h)
  - Build: Shuffled and duplicated event streams give the same final state.
  - Done when: Property test passes.
  - Needs: T8.5, T8.6
- [ ] **T8.8. Events endpoints and reprocess** (2.5h)
  - Build: List, detail (parsed payload only), audited reprocess for failed events.
  - Done when: Raw bodies never returned. Non-admin cannot reprocess.
  - Needs: T8.3
- [ ] **T8.9. Events pages** (3h)
  - Build: List, detail and payload viewer rendered as text.
  - Done when: Payload fields render as text, never HTML.
  - Needs: T8.8

### S9. Settlement sync and the mock provider API

**Goal.** Settlements are pulled, not pushed: a scheduled sync that behaves the same as an import.

**Demo.** Part of D4.  
**Depends on.** S4b, S8  
**Slice estimate.** 16.5 hours across 6 tasks.

- [ ] **T9.1. Settlement normalizer** (3h)
  - Build: Shared with file import; Paystack settlement fields and units verified. Confirm the settlement endpoints' amount units and the v4 field names.
  - Done when: Same input from file and API gives identical records.
  - Needs: S8
- [ ] **T9.2. Mock provider API** (3h)
  - Build: Settlement endpoints with pagination inside the simulator package.
  - Done when: Sync can run entirely against it.
  - Needs: T9.1
- [ ] **T9.3. Scheduled pull and sync state** (3h) **NEW**
  - Build: pg-boss schedule per provider updating `provider_sync_state`. Spike 2 never exercised scheduling and every worker mode has it off: test it and choose the process that runs it.
  - Done when: Last attempt, success and error recorded.
  - Needs: T9.2
- [ ] **T9.4. Idempotency and equivalence test** (2.5h)
  - Build: Running a sync twice adds nothing, and equals the import path.
  - Done when: Test passes.
  - Needs: T9.3
- [ ] **T9.5. Failure and recovery** (2h)
  - Build: Backoff, last-error surfacing, automatic recovery.
  - Done when: A failing mock API shows a failing sync, then recovers.
  - Needs: T9.3
- [ ] **T9.6. Sync endpoints and panel** (3h)
  - Build: `GET /ops/sync`, admin run-now, Ops panel and dashboard strip states.
  - Done when: Healthy, stale and failing states visible.
  - Needs: T9.5

### S10. Simulator panel

**Goal.** Prove reliability on demand: duplicate webhooks, delays, mismatches, failed jobs and concurrency, all through production paths.

**Demo.** D4: run a chaos scenario and watch the system recover.  
**Depends on.** S8, S9  
**Slice estimate.** 23.5 hours across 8 tasks.

- [ ] **T10.1. Seeded generator core** (3h)
  - Build: Deterministic orders, provider payments, settlements and bank lines from a seed.
  - Done when: Same seed gives identical output.
  - Needs: S9
- [ ] **T10.2. Scenarios: amount mismatch, delayed settlement** (2.5h)
  - Build: Deliver through the real import and sync paths.
  - Done when: Documented end state reached.
  - Needs: T10.1
- [ ] **T10.3. Scenarios: duplicate and out-of-order webhooks** (3h)
  - Build: Send signed events to the real endpoint, including redelivery schedules.
  - Done when: Convergence holds.
  - Needs: T10.1, S8
- [ ] **T10.4. Fault injection wrapper** (3h) **NEW**
  - Build: Job wrapper that consults `fault_injection` only when `SIMULATOR_ENABLED=true`.
  - Done when: Fails exactly N jobs, then recovers.
  - Needs: T10.1
- [ ] **T10.5. Scenarios: job failure, concurrent processing** (3h)
  - Build: Combine faults and parallel runs.
  - Done when: No lost or duplicated effect.
  - Needs: T10.4
- [ ] **T10.6. Simulator endpoints and gating** (3h)
  - Build: Runs and faults endpoints, 404 when disabled for everyone including Admin.
  - Done when: Disabled returns 404 with no mention of the feature.
  - Needs: T10.4
- [ ] **T10.7. Simulator UI** (3h)
  - Build: Scenario cards, run status polling, fault controls.
  - Done when: Run progress visible, faults cancel.
  - Needs: T10.6
- [ ] **T10.8. Scenario end-state tests** (3h)
  - Build: One test per scenario asserting the documented outcome, reproducible by seed.
  - Done when: All six pass in CI.
  - Needs: T10.5, T10.7

### S11. Audit screen and Ops

**Goal.** See everything that happened, and the health of the machinery.

**Demo.** Part of D4.  
**Depends on.** S4b, S0b (Spike 2)  
**Slice estimate.** 15 hours across 6 tasks.

- [ ] **T11.1. `GET /audit`** (2.5h)
  - Build: Filters, keyset, entity history.
  - Done when: Each filter tested.
  - Needs: S4b
- [ ] **T11.2. Audit page** (3h)
  - Build: Filters, absolute time, reusable entity timeline.
  - Done when: Correlation id filter works.
  - Needs: T11.1
- [ ] **T11.3. Ops jobs endpoints** (3h) **NEW**
  - Build: Summary, failed and dead jobs, audited retry, using the approach decided in Spike 2.
  - Done when: Non-admin denied. Retry is audited.
  - Needs: T0b.11
- [ ] **T11.4. Matching runs endpoints** (2h)
  - Build: List and start a run.
  - Done when: Scope validated.
  - Needs: S4b
- [ ] **T11.5. Ops page** (3h)
  - Build: Polling panels for jobs, runs, sync.
  - Done when: Dead-letter jobs highlighted.
  - Needs: T11.3, T11.4
- [ ] **T11.6. Denial tests** (1.5h)
  - Build: Non-admin and Viewer access to Ops and audit-retry.
  - Done when: All denied with 403.
  - Needs: T11.5

### S12. Admin (users, accounts, rules)

**Goal.** Administrators manage people and configuration.

**Demo.** Optional for D5.  
**Depends on.** S1  
**Slice estimate.** 13.5 hours across 5 tasks.

- [ ] **T12.1. Users endpoints** (3h) **NEW**
  - Build: Create, change role, deactivate with session revocation, `LAST_ADMIN`.
  - Done when: Deactivation ends the user's sessions.
  - Needs: S1
- [ ] **T12.2. Accounts and rules endpoints** (2.5h)
  - Build: Source accounts, read rule versions, activate one.
  - Done when: Activation leaves exactly one active ruleset.
  - Needs: S1
- [ ] **T12.3. Users page** (3h)
  - Build: List, create, role, deactivate.
  - Done when: Last-admin guard visible.
  - Needs: T12.1
- [ ] **T12.4. Accounts and rules pages** (3h)
  - Build: Lists, read-only rules, activate.
  - Done when: Viewer and Analyst blocked.
  - Needs: T12.2
- [ ] **T12.5. Admin tests** (2h)
  - Build: Last admin and session-end behaviour.
  - Done when: Tests pass.
  - Needs: T12.3

### S13. Polish and demo readiness

**Goal.** Make it recordable and impressive: every sleekness moment working, every state looked at.

**Demo.** D5: the polished, recordable demo.  
**Depends on.** S6, S7, S10  
**Slice estimate.** 36 hours across 14 tasks.

- [ ] **T13.1. Login vignette** (3h)
  - Build: CSS and SVG animation following a ₦10,000 payment until it lands ₦150 short.
  - Done when: Static frame under reduced motion.
  - Needs: S6
- [ ] **T13.2. Stamps finalized** (1.5h)
  - Build: Stamp component and placement rules.
  - Done when: Never in lists, one per page.
  - Needs: S6
- [ ] **T13.3. Print brief** (3h)
  - Build: Print stylesheet for the exception brief.
  - Done when: One page, legible in greyscale.
  - Needs: S6
- [ ] **T13.4. Motion pass** (2.5h)
  - Build: Tokens, durations and reduced-motion audit.
  - Done when: No count-up, nothing animates that should not.
  - Needs: S6
- [ ] **T13.5. Copy and voice pass** (2.5h)
  - Build: Every screen against DESIGN.md section 8.
  - Done when: No exclamation marks, no "Oops".
  - Needs: S10
- [ ] **T13.6. Dark mode audit** (2.5h)
  - Build: Every screen in night ledger.
  - Done when: No contrast failures, no inverted look.
  - Needs: S10
- [ ] **T13.7. Accessibility audit** (3h)
  - Build: Axe on every screen's main states plus a manual keyboard pass.
  - Done when: Zero violations, all flows keyboard operable.
  - Needs: S10
- [ ] **T13.8. 360px pass** (2h)
  - Build: Statement cards and sheets on small screens.
  - Done when: No horizontal page scroll.
  - Needs: S10
- [ ] **T13.9. 30-day demo dataset** (3h)
  - Build: Generator tuned to the distribution in BACKEND_CONTRACT.md section 9.
  - Done when: Every exception category present, ages 0 to 14 days.
  - Needs: S10
- [ ] **T13.10. Demo reset and demo Viewer** (2.5h)
  - Build: Reset script guarded by `DEMO_MODE`, `POST /demo/session`.
  - Done when: Cannot run when `DEMO_MODE` is off. No password in the bundle.
  - Needs: T13.9
- [ ] **T13.14. Containers for web, API and worker** (3h) **NEW**
  - Build: A Dockerfile each for web, api and worker, their Compose services, and a one-off migration service that uses the owner login. Running the apps on the host with `pnpm` keeps working. TLS and the domain stay in T13.13. See ADR 0019. Also owns three deferred items: a dependency audit in CI, the generated OpenAPI document with its drift check, and a Node 26 CI job.
  - Done when: On a clean clone with `.env` filled in, `docker compose up` serves the page and the API on one URL and the worker heartbeat row updates.
  - Needs: T0.13, T0.15
- [ ] **T13.11. README, screenshots and demo recording** (3h)
  - Build: README, screenshots in both themes, a 60-second recording.
  - Done when: A stranger can run it from the README.
  - Needs: T13.10, T13.14
- [ ] **T13.12. Sleekness sign-off** (1.5h)
  - Build: Walk DESIGN.md section 12 on every screen.
  - Done when: Checklist passes.
  - Needs: T13.11
- [ ] **T13.13. Deployment rehearsal (only if a live demo is wanted)** (3h) **NEW**
  - Build: Deploy the Compose stack to the chosen host and leave it running for 48 hours with the worker heartbeat watched. Apply the hosting decision note.
  - Done when: Stack survives 48 hours with no manual intervention, and the demo Viewer signs in from a phone. Skip this task if the decision was Compose plus a recording.
  - Needs: T13.10, T13.14, T0b.13

## 6. Risk register

The riskiest or least familiar parts are early on purpose. Each row names the task, what could go wrong, the earliest check, and the fallback.

| Risk | Tasks | Why it is risky | Earliest check | Fallback if it fails |
| --- | --- | --- | --- | --- |
| Prisma 7 with the custom SQL (partial indexes, CHECKs, triggers, generated columns, composite keys) | T0.3, T0.4 | Verified in T0.4 (Prisma 7.10.1, PostgreSQL 17): the SQL applies as written and the 84 checks pass. Prisma models partial indexes (preview feature) but not CHECKs, triggers or policies, so `migrate diff` cannot guard those. Prisma also sees no grants and does not notice an edited applied migration, so the static migration tests stay in CI (`docs/prisma-drift.md`) | CI runs both the 84 checks and `migrate diff --exit-code` | Run the SQL migrations with a small runner, and use Prisma for queries only (or Kysely for the write path) |
| Better Auth with Fastify, Prisma 7 and cookies across the proxy | T0b.2, T0b.3, T1.1 | Verified in Spike 3 (Better Auth 1.7.30, `@fastify/rate-limit` 11.3.0): roles, base path, body handling, rate limiting, one origin and `Secure` cookies (ADR 0016). Still unverified: the client address behind the hosted proxy (T13.13) | T1.1 on the real code | Another auth library, or sessions built on audited primitives, keeping the single-origin design |
| pg-boss transactional enqueue and send-only mode | T0b.9 to T0b.12, T3.6 | Decided in ADR 0018: pg-boss 12.40.1 passed enqueue, crash, retry, dead letter, send-only mode, pools and privileges. Still open: the production install migration (T3.6) and scheduling (T9.3) | T3.6 | Outbox table with a relay (built and tested in T0b.12, ADR 0018) |
| Locking strategy under contention | T0b.7, T0b.8, T4b.2, T4b.5 | A double match is the failure the project exists to prevent | Spike 1, then the concurrency test on the real code | Decided in ADR 0017: ordered `FOR UPDATE` plus the unique index. Advisory locks are the measured fallback; serializable with retry and optimistic version were measured and rejected. The unique index is the safety net regardless |
| Matching semantics | T4a.3, T4a.7 | Fees, refunds and batches create ambiguous cases | T4a.3 must read cleanly as data before engine code | Narrow the rules (for example no refunds inside batches) and push the rest to manual match |
| Trail derivation speed | T2.1, T2.10 | Several joins per row | T2.3 benchmark at 100k records | Compute only visible columns, cache, or precompute per record |
| Import at scale and in chunks | T3.6, T3.7, T3.12 | Queue behaviour, memory, and the dev proxy's upload limits are unverified | T3.12 at 50,000 rows | Smaller chunks, stream to disk, or use Caddy in dev |
| Manual match and reverse races | T6.1, T6.11 | The user-visible concurrency story | Two-session Playwright test | Surface the conflict clearly and keep the sheet open (already designed) |
| Webhook projection ordering | T8.4 | Order tolerance is easy to get subtly wrong | T8.7 property test | Keep the event log and recompute the projection on demand |
| Provider specifics and test accounts | T0b.6, T3.4, T8.2 | Signatures and charge units verified on real captures (T0b.6). Still unknown: a retry after a failure, and the Flutterwave dedupe key | T8.2 | Fixtures from the official documentation samples, with the gaps recorded |
| Hosting a live demo | T0b.13, T13.13 | Decided in ADR 0019: Compose plus a recording; a paid VPS only when a live demo is wanted. 2 GiB of memory is an estimate | The 48-hour rehearsal in T13.13 | Compose plus a recorded demo |

## 7. Demo milestones

| Milestone | After | What you can screen-record or show |
| --- | --- | --- |
| D0 | S0 | `docker compose up`, then seeded records on a page, served from Postgres through the API and Next.js behind one origin |
| E1 | S0b | Three spike reports: concurrency, queue transactions, and signed webhooks with real fixtures. Engineering evidence, great for interviews |
| E2 | S4a | The scenario table passing, with the ₦150 case, as a test report |
| D1 | S1, S2 | Sign in as each role and browse records with trails that make broken ones obvious |
| D2 | S3, S4b | Import a file and watch matches and exceptions appear |
| D3 | S5, S6, S7 | **The core story:** open the ₦150 exception, assign it, comment, manually match, unreconcile, and watch Today change |
| D4 | S8, S9, S10 (and S11) | Run a chaos scenario (duplicate and out-of-order webhooks, failed jobs, concurrency) and watch the system recover, with the audit trail to prove it |
| D5 | S13 | The polished recording: login vignette, rulers, trail, consequence sheet, print brief |

## 8. Time estimate

- **Tasks:** 156, each 1 to 3 hours.
- **Base estimate: 415.5 hours.**
- **Realistic estimate: 467.5 hours.** Base, plus 40 percent on the 130 hours flagged RISKY or NEW, because those are the tasks that run over.
- **Pessimistic estimate: 623.3 hours.** Everything runs 50 percent over, which is common on a first project of this kind.

| Hours per week | Base | Realistic | Pessimistic |
| --- | --- | --- | --- |
| 10 | 42 weeks | 47 weeks | 62 weeks |
| 15 | 28 weeks | 31 weeks | 42 weeks |
| 20 | 21 weeks | 23 weeks | 31 weeks |
| 30 | 14 weeks | 16 weeks | 21 weeks |

These are my estimates, not measurements. Treat the first two slices as calibration: if S0 and S0b take far more than 77 hours together, rescale everything after them by the same ratio before committing to a date.

## 9. What to cut if time runs out

Cut in this order. Each cut keeps the product coherent. The hours are base estimates.

| Order | Cut | Saves | What remains |
| --- | --- | --- | --- |
| 1 | S12 Admin (all of it) | 13.5h | Seeded users and read-only rules, which the demo does not need |
| 2 | S11 Ops pages (T11.3 to T11.5) | 8h | The audit screen and the health strip. Replace the jobs page with a link to the queue dashboard package |
| 3 | S9 Settlement sync except the normalizer (T9.2 to T9.6) | 13.5h | Settlements through file import, which behaves identically by design |
| 4 | S8 Events screen, reduced to a plain list (T8.9 becomes a 1h table) | 2h | Full webhook ingestion and every test. Only the screen is simplified |
| 5 | S13 stamps and login vignette (T13.1, T13.2) | 4.5h | Keep the print brief, the accessibility pass and the dataset |

Total saved: about 41.5 hours of base estimate.

**Never cut:** the spikes (S0b), the matching core (S4a, S4b), the concurrency UX (S6), the audit guarantees, and the simulator's failure scenarios (S10). They are what make this a backend project and not a dashboard.

## 10. Working agreements

- One branch per slice, one commit per task, one-line messages. Merge when the slice demo works.
- Spike code lives in `/spikes` with a `RESULT.md` and an ADR each. It is kept as evidence and never imported by the app.
- Read every change before accepting it. If you cannot explain a line, ask for the explanation. This is the part of the work that turns into interview answers.
- When a task takes more than 1.5 times its estimate, stop and write down why. That note is the input for re-estimating the next slice.
- Update the docs in the same branch as the code that changes them.
- Keep the screenshot loop (Prompt 7) for every UI task: mobile and desktop, light and dark, two or three rounds.

## 11. Open questions

| Question | Why it matters |
| --- | --- |
| How many hours per week can you give this? | Turns hours into dated weeks, and decides whether the cut list is needed |
| Is the slice order acceptable? | The main change from UI_SLICES.md is pulling the matching core (S4a) ahead of the screens |
