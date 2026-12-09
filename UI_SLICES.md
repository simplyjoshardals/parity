# UI_SLICES.md: combined UI and backend slices for Parity

Status: Draft v1 (Prompt 4, step 6). Paste into BUILD_PLAN.md (Prompt 5 will refine, order and estimate them properly). Mode: NEW PROJECT, so every slice pairs the backend work it depends on with the screens it delivers, and each is usable end to end.

Slices are ordered by what a first-time visitor needs to see first, with the riskiest and least familiar parts early. **RISKY** marks slices where something may force a design change.

## How to read the estimates

Hours are for one developer, combined backend and UI, **including tests**, and assume you use an AI assistant and read every change. They are my estimates, not measurements, and first-time backend patterns (queues, locking, signatures) usually run 30 to 50 percent over. Prompt 5 will refine them against your actual weekly hours.

**Total: about 314 to 472 hours.** At 10 hours a week that is roughly 31 to 47 weeks. At 20 hours a week, about 16 to 24 weeks. If that is too long, the cut order at the end is how to shrink it without losing the story.

---

## Slices

- [ ] **S0. Foundations** · 24 to 36h · depends on nothing
  - **Delivers:** monorepo scaffold, Docker Compose (Postgres, API, worker, web, proxy), CI (lint, type-check, tests), Prisma 7 with the `db-kit` SQL as migrations, design tokens, fonts, the `<Icon>` wrapper, base components (Button, Input, Slip, Money, Trail, Reference, Skeleton), the dev-only glyph, states and gallery pages, mock-mode skeleton (`API_MODE=mock`).
  - **Backend:** scaffold only. Migrations 0001 to 0013 applied through Prisma with the custom SQL parts.
  - **Acceptance:**
    - [ ] `docker compose up` starts every service and a health check passes.
    - [ ] CI runs lint, type-check and unit tests on every push.
    - [ ] The `db-kit` test suite (84 checks) passes against the Prisma-built database, and `prisma migrate diff --exit-code` reports no difference in CI (it guards columns and indexes; the 84 checks guard CHECKs, triggers, policies and over-broad grants).
    - [x] The glyph page renders `₦1,234,567.89` in Fraunces, Source Sans 3 and Source Code Pro with the intended family each time (with `latin-ext` loaded), and a test fails if any font call loses `latin-ext` (so ₦ stays in the preload).
    - [ ] Light and dark tokens switch with no flash. `cookies()` behaviour confirmed in the installed Next version (T0.9) and `headers()` behaviour confirmed (T0.11).
    - [x] `Money` has unit tests: BigInt parsing, dimmed kobo, parentheses negatives, copy value.
  - **Risk:** medium. Prisma and custom SQL coexisting (DATA_MODEL.md section 8.2).

- [ ] **S0b. Architecture spikes (gates)** · 30 to 45h · depends on S0 · **RISKY**
  - **Delivers:** the three spikes in ARCHITECTURE.md section 9 with written `RESULT.md` files and ADRs.
  - **Acceptance:** every spike's pass criteria are met, or the documented fallback is chosen. Spike 2 also confirms job state names and the queue-stats source. Spike 3 also confirms the admin user-management approach and captures real signed webhook fixtures from free Paystack and Flutterwave test accounts.
  - **Risk:** high. This is where the design is proven or changed. Do not start S4 or S8 until it passes.

- [ ] **S1. Sign-in, session and shell** · 16 to 24h · depends on S0, S0b (Spike 3) · **RISKY**
  - **Screens and states:** sign-in (invalid credentials, rate limited, deactivated, session-ended notice), shell with index tabs (role-filtered), theme toggle (the control is built in T0.9 as `components/islands/ThemeToggle.tsx`; S1 places it in the shell), offline strip, 403, 404, error pages, account page.
  - **Backend:** Better Auth in Fastify, `GET /me` with `permissions`, authorization policy module, login rate limit, `POST /demo/session` behind `DEMO_MODE`.
  - **Acceptance:**
    - [ ] Sign in and out work. The session cookie is `HttpOnly`, `Secure` (behind TLS) and `SameSite=Lax`. No token in browser storage.
    - [ ] A deactivated user is refused. A stale cookie after deactivation fails on the next request.
    - [ ] A Viewer sees no mutating entry points. Admin tools are hidden for non-admins.
    - [ ] A 401 returns to sign-in with the notice and comes back to the same page afterwards. A 403 shows the forbidden page naming the role.
    - [ ] The API-level checks 1 to 4 from DATA_MODEL.md section 9.2 pass as `inject()` tests.
    - [ ] `@hookform/resolvers` and Zod versions confirmed compatible. CSP strategy and the `proxy`/`middleware` file convention decided and recorded.
    - [ ] axe clean on sign-in and the shell, light and dark, at 360 and 1280.
  - **Risk:** medium. Cookies across the proxy, the Next server and the API.

- [ ] **S2. Records explorer, record detail and the trail** · 20 to 30h · depends on S1 · **RISKY**
  - **Screens and states:** Records (source tabs, filters in the URL, keyset pagination, voided toggle, compact density, statement cards at 360), Record detail (unmatched, partly matched, voided, has exception). Loading, empty, filtered-empty, error, partial.
  - **Backend:** `GET /records`, `GET /records/{id}`, `GET /records/{id}/history`, trail derivation, the 30-day generator stub plus the 120k-record performance dataset.
  - **Acceptance:**
    - [ ] The trail is correct for every scenario in the seed (clean path, the ₦150 shortfall, batched settlement, partial refund, duplicate charge, missing at provider, settlement not yet in bank).
    - [ ] A page of 50 records with trails returns in under 200ms at the 95th percentile with 100k records, or the documented fallback is applied.
    - [ ] Trail has a full-sentence accessible name. The row is a real link.
    - [ ] Filters and cursors survive reload and sharing. Works at 360 (cards), 768 and 1280.
    - [ ] Test states pages cover loading, empty, filtered-empty, error and partial.
  - **Risk:** high. Trail performance (BACKEND_CONTRACT.md 4.3).

- [ ] **S3. Imports** · 24 to 36h · depends on S1, S0b (Spike 2) · **RISKY**
  - **Screens and states:** upload wizard (account, file, column mapping, preview, confirm), import history, import detail (queued, processing with progress, completed, completed with errors, failed, voided), per-row results, void.
  - **Backend:** `POST /imports/preview`, `POST /imports`, worker import job in short chunks, per-row outcomes, duplicate-file detection, `POST /imports/{id}/void`, `GET /imports*`.
  - **Acceptance:**
    - [ ] A 50,000-row file imports in the background with visible progress and no UI blocking.
    - [ ] Re-uploading the same file shows exactly: "This file was already imported on <time> (IMP-xxxx). Nothing was added."
    - [ ] A file with bad rows ends as "completed with errors" with each rejected row and its reason code listed.
    - [ ] Wrong type and oversize files are refused before processing.
    - [ ] Voiding a batch with active matches lists them in the consequence sheet and does not proceed.
    - [ ] Progress is announced through a throttled `aria-live` region.
    - [ ] A large CSV works through the dev rewrite, or Caddy is used in dev.
  - **Risk:** high. Queue behaviour and parsing at size.

- [ ] **S4. Matching engine, matches list and detail** · 30 to 45h · depends on S0b (Spikes 1, 2), S3 · **RISKY**
  - **Screens and states:** Matches (filters, difference-not-zero), Match detail (balanced, active with difference, reversed).
  - **Backend:** the pure matching pipeline in `domain` (candidates, scoring, decision), the table-driven scenario suite (20 to 30 cases), the run model (`matching_run`), auto-apply, exception raising with deduplication, `GET /matches*`.
  - **Acceptance:**
    - [ ] Starting from raw records only, the engine reproduces every seeded match and exception.
    - [ ] A run is idempotent and resumable, and two concurrent runs never double-match (the Spike 1 strategy, with a concurrency test through the real code).
    - [ ] Match detail shows expected, actual and difference as a statement with a double rule, with confidence and ruleset version.
    - [ ] Settlement and window rules come from the active ruleset data, not constants.
  - **Risk:** high. Matching semantics are the heart of the project.

- [ ] **S5. Exceptions queue and detail (read, assign, comment)** · 24 to 36h · depends on S4
  - **Screens and states:** Exceptions queue (open, mine, unassigned, overdue, inbox zero), Exception detail (open, assigned, in progress, resolved view), the money trail that draws and stops at the break, evidence list, timeline, assign menu, comment form, conflict banner, Viewer read-only.
  - **Backend:** `GET /exceptions*`, timeline merge (audit plus comments), assign, status, comments.
  - **Acceptance:**
    - [ ] The money trail draws left to right and stops at the first break, and shows the stage amounts and the difference under a double rule. Reduced motion shows it complete.
    - [ ] The timeline shows absolute WAT times and uses the shared audit-action-to-sentence mapping.
    - [ ] Assigning with a stale version shows the conflict banner and keeps the user's text.
    - [ ] A Viewer can read everything and sees no action buttons. The API-level checks 2, 6 and 7 pass.
    - [ ] "Nothing to chase." shows when the queue is empty.

- [ ] **S6. Resolve, manual match, unreconcile and concurrency UX** · 24 to 36h · depends on S5 · **RISKY**
  - **Screens and states:** manual match builder (selection, running totals, balanced or not, reason required, conflict), resolve and reopen sheets, consequence sheet for unreconcile (with dry run), settle motion, stamps (RESOLVED, REVERSED), receipt strip.
  - **Backend:** `POST /matches`, `POST /matches/{id}/reverse` with `dryRun`, resolve, reopen, status transitions, `Idempotency-Key` handling, audit rows written in the same transaction.
  - **Acceptance:**
    - [ ] The consequence sheet lists exactly what the dry run says will happen (records freed, exceptions reopened).
    - [ ] Two browser sessions racing to match the same record produce one success and one clear "Your match was not applied." (Playwright test).
    - [ ] Every use case has a test asserting the audit row's actor, before, after and reason (API-level check 15).
    - [ ] Replaying a request with the same `Idempotency-Key` returns the same result and changes nothing.
    - [ ] Resolve without a note is refused with a field error.
  - **Risk:** high. This is the concurrency story users will see.

- [ ] **S7. Today (rulers, chase list, health strip)** · 16 to 24h · depends on S4, S5
  - **Screens and states:** Today with the three rulers, chase list, headline, health strip, stale-sync and worker-down strips, no-data, partial, all-clear.
  - **Backend:** `GET /dashboard/summary` using the tested query, `GET /ops/health`, the worker heartbeat writer (about every 10s), sync-state updates.
  - **Acceptance:**
    - [ ] On the seed, the rulers show exactly the hand-computed totals (leg 3: agreed ₦19,162.50, disputed ₦9,850.00, waiting ₦5,910.00).
    - [ ] Segments are solid, hatched and outlined, with a visually hidden table of the same numbers.
    - [ ] Stopping the worker shows the worker-down strip within 30 to 40 seconds.
    - [ ] The three rulers are never summed anywhere on the page.
  - **Risk:** low to medium.

- [ ] **S8. Webhooks and the Events screen** · 20 to 30h · depends on S0b (Spike 3), S4 · **RISKY**
  - **Screens and states:** Events list and detail (received, processed, awaiting dependency, failed, ignored), parsed payload as text, reprocess (Admin, audited).
  - **Backend:** the webhook plugin (scoped raw-body parser, signature verification, dedupe, enqueue in the same transaction), the process-event worker (monotonic projection, parked refunds), event endpoints, fixtures from the real signed captures.
  - **Acceptance:**
    - [ ] A signed fixture verifies. A one-byte change is rejected with 401 and no row.
    - [ ] Delivering the same event twice produces one event. Shuffling event order produces the same final projection (property test).
    - [ ] A refund arriving before its charge is parked and applied when the charge arrives.
    - [ ] Payload fields render as text, never as HTML.
  - **Risk:** medium. Provider specifics.

- [ ] **S9. Settlement sync and the mock provider API** · 16 to 24h · depends on S4, S8
  - **Screens and states:** sync panels on Ops and the dashboard strip (healthy, stale, failing).
  - **Backend:** scheduled pull per provider, the settlement normalizer shared with file import, `provider_sync_state` updates, the mock provider API inside the simulator, `GET /ops/sync`, `POST /ops/sync/{accountId}/run`.
  - **Acceptance:**
    - [ ] A sync is idempotent and produces the same records as the equivalent file import.
    - [ ] A failing provider API surfaces as a failing sync with the last error, and recovers on its own.

- [ ] **S10. Simulator panel** · 20 to 30h · depends on S8, S9
  - **Screens and states:** scenario cards, run status with progress, fault controls, disabled state (404 when off).
  - **Backend:** six scenarios (duplicate webhook, out-of-order events, delayed settlement, amount mismatch, job failure, concurrent processing), seeded generator, fault-injection wrapper on jobs, run tracking, the endpoints in BACKEND_CONTRACT.md 3.8.
  - **Acceptance:**
    - [ ] Each scenario produces its documented end state, and the same seed reproduces it.
    - [ ] "Fail the next N jobs" fails exactly N jobs and then the system recovers without intervention.
    - [ ] With `SIMULATOR_ENABLED=false` every simulator route returns 404, even for an Admin.

- [ ] **S11. Audit screen and Ops (jobs, runs)** · 14 to 22h · depends on S4, S0b (Spike 2)
  - **Screens and states:** Audit (filters, absolute time), Ops (queue counts, failed and dead jobs, matching runs), audited retry.
  - **Backend:** `GET /audit`, `GET /ops/jobs*`, `POST /ops/jobs/{id}/retry`, `GET /ops/runs`, `POST /ops/runs`.
  - **Acceptance:**
    - [ ] Filtering the audit log by entity, actor, action, time and correlation id works and is keyset-paged.
    - [ ] Retrying a dead job is audited and cannot be done by a non-Admin.

- [ ] **S12. Admin (users, accounts, rules)** · 12 to 18h · depends on S1
  - **Screens and states:** Users (create, change role, deactivate, last-admin guard), Accounts, Rules (read-only versions, activate).
  - **Backend:** `/admin/users`, `/admin/accounts`, `/admin/rulesets*`.
  - **Acceptance:**
    - [ ] Deactivating a user also ends their sessions.
    - [ ] The last admin cannot be removed or deactivated (`LAST_ADMIN`).

- [ ] **S13. Polish and demo readiness** · 24 to 36h · depends on S6, S7, S10
  - **Delivers:** login vignette, stamps, the print brief, the motion pass, the copy and voice pass, dark-mode audit, accessibility audit (axe plus a manual keyboard pass), 360px pass, empty and error states in voice, the 30-day dataset, demo reset script, demo Viewer sign-in, README screenshots and a short recording.
  - **Acceptance:**
    - [ ] The sleekness checklist in DESIGN.md section 12 passes on every screen.
    - [ ] The exception brief prints to one page, legibly in greyscale.
    - [ ] The login vignette is static under reduced motion.
    - [ ] The hosted demo (if deployed) signs in as Viewer with one click and exposes no password.

### Later (post-MVP)

- [ ] **L1. Review queue (suggestions)**: add DATA_MODEL.md section 8.2 tables with grants, guards and tests.
- [ ] **L2. Second provider adapter** (Flutterwave, v4 first).
- [ ] **L3. Maker-checker**: approvals for write-offs and high-value unreconciles.
- [ ] **L4. Rule-editing UI**.

---

## Demo milestones

| After | You can show |
| --- | --- |
| D1: S0 to S2 | Sign in and browse seeded records, with trails that make broken ones obvious |
| D2: S3 and S4 | Import a file and watch matches and exceptions appear |
| D3: S5 to S7 | **The core story:** open the ₦150 exception, assign it, comment, manually match, unreconcile, and see Today change |
| D4: S8 to S10 | Run a chaos scenario (duplicate and out-of-order webhooks, failed jobs) and watch the system recover |
| D5: S13 | The polished, recordable demo |

## If time runs short: cut order

1. **S12 Admin.** Use seeded users and read-only rules.
2. **S11 Ops detail.** Keep the audit screen, replace the jobs page with a link to the queue dashboard package.
3. **S9 Settlement sync.** Keep file import as the settlement path. Keep the mock API only if the simulator needs it.
4. **S8 Events screen.** Keep webhook ingestion and its tests. Reduce the screen to a plain list.
5. **S13 extras.** Cut stamps first, then the vignette. Keep the print brief and the accessibility pass.

**Never cut:** S0b spikes, S4 matching, S6 concurrency UX, the audit guarantees, the simulator's failure scenarios. They are what make the project a backend project.
