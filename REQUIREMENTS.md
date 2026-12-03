# REQUIREMENTS.md: Financial Operations & Reconciliation Platform

Status: Draft v1 (Prompt 1 output). Next: ARCHITECTURE.md (Prompt 2).

---

## 0. Decisions and assumptions

### Decisions (confirmed)

| Area | Decision |
| --- | --- |
| Tenancy | Single business. No multi-tenancy. |
| Providers | Two simulated providers (Paystack-like, Flutterwave-like) behind one adapter interface. |
| Currency | NGN for MVP. Data model carries an ISO currency code so other currencies can be added later. |
| Matching | Defined rules with a configurable foundation. High-confidence matches are applied automatically. Ambiguous cases go to a human review queue. No rule-builder UI yet. |
| Roles | Admin, Finance Analyst, Viewer. Maker-checker approval for sensitive manual adjustments (see user stories for the scoped version). |
| Async | PostgreSQL-backed job queue initially. pg-boss vs BullMQ to be evaluated in ARCHITECTURE.md. |
| Deployment | Full system runs locally with Docker Compose. Live demo if practical, and it must include the worker process. |
| Simulator | Both an in-app scenario panel and a separate generator (CLI) for webhooks and statement files. |
| Shape | Next.js frontend (UI only), a standalone Fastify API, and a separate Node worker, sharing one database and one domain-logic package. Business logic lives in the shared application and domain layers, not in HTTP handlers. Auth is Better Auth, running in the API. |

### Assumptions

- Money is stored as integer minor units (kobo) plus a currency code. Never floats.
- Auth uses an established library, not hand-rolled.
- Statement and provider imports are CSV and JSON files with a column-mapping step. No live bank integration, no PDF parsing.
- Provider integrations are simulated, but webhooks use realistic payloads and HMAC signature verification.
- The audit trail is append-only, enforced at the database level (not just by application convention).
- Synthetic data only. No real card data, ever.
- No double-entry ledger or general accounting. The system tracks reconciliation state and adjustments, not books.
- Scale target: tens of thousands of transactions per demo dataset, with measured performance at that size.
- Accessibility target is WCAG AA basics (keyboard, contrast, labels, focus), not a formal audit.
- Provider fee rules are configurable data, not hard-coded. Real provider fee schedules must be verified against the provider's own documentation before the simulator claims to mirror them.

### Engineering-over-free principle

Free tiers are a preference, not a constraint. If a paid or heavier technology is clearly better for demonstrating the relevant backend skills, ARCHITECTURE.md will say so, explain the trade-off and recommend it. Anything that costs money will be flagged with a $0 alternative.

---

## 1. Problem statement

**Who it's for:** Finance and payment-operations teams at businesses that collect payments through external providers and need to prove that the money the business thinks it earned is the money that actually landed in its bank account.

**The problem:** Three independent sources describe the same money and rarely agree:

1. The business's own records (orders and payments it believes happened).
2. The payment provider's records (payments, fees, refunds, settlements).
3. The bank statement (what actually arrived or left).

Differences in timing, fees, batching, refunds, duplicates and missing records mean teams spend hours in spreadsheets finding why a settlement is short by a few hundred naira. Errors are hard to trace and hard to prove, and fixes are rarely audited.

**The solution:** A platform that ingests all three sources, normalizes them, matches related records, flags discrepancies as exceptions, and gives operators a safe workflow to investigate, assign, resolve and, when needed, reverse their decisions, with a complete audit trail.

**Worked example:** A customer pays ₦10,000. The provider records ₦10,000 and deducts a ₦150 fee, so the expected settlement is ₦9,850. The bank shows ₦9,700. The system matches the three records, computes the ₦150 unexplained difference and opens an exception with the evidence attached.

**What success looks like:**

- A reviewer can load a realistic synthetic dataset, run reconciliation and see most records matched automatically with the rest explained as categorized exceptions.
- Every automated or manual action is traceable in an immutable history.
- The system stays correct under duplicate webhooks, out-of-order events, retries, job failures and concurrent operators. This is demonstrable on demand through the simulator.
- A hiring engineer can read the code and see deliberate decisions about transactions, idempotency, concurrency and failure recovery.

---

## 2. Honest assessment: is this worth building?

Reconciliation tooling already exists (for example Modern Treasury, Stripe's own reconciliation reports, and dedicated reconciliation vendors and accounting-suite features). As a *product*, competing with them is not the goal and would be a bad idea.

What makes this worth building as a **portfolio project**:

- It forces real backend problems that CRUD apps never touch: idempotency, out-of-order events, state machines, row-level locking, retries, append-only audit and settlement math.
- The domain is concrete and explainable in an interview (the ₦150 example takes thirty seconds).
- The Nigerian payments context (provider fees, delayed settlements, naira) is a genuine differentiator and not a clone of a US tutorial project.

**The main danger is scope.** The idea is not too big if the MVP is held tight, but it is too big if every bullet in the original description ships at full depth. Section 7 cuts accordingly.

**Positioning rule:** Describe this as "a reconciliation engine and operations workflow, demonstrated against simulated providers", not as a production fintech product. Overclaiming will hurt more than it helps in interviews.

---

## 3. User stories

Roles: **Admin**, **Analyst** (Finance Analyst), **Viewer**.

### MUST have (project is broken without these)

**Ingestion**

- M1. As an Analyst, I can import a provider settlement/transaction file (CSV or JSON) with column mapping, and see a per-row result (accepted, rejected with reason, duplicate). Provider settlements are not delivered by webhook, so file import is the MVP path for settlement data.
- M2. As an Analyst, I can import a bank statement (CSV) the same way.
- M3. As the system, I accept signed provider webhooks, verify the signature, store the raw event, and process each event exactly once in effect, even if it is delivered twice or out of order.
- M4. As the system, I record internal application payments (via an API or import) as the "what we believe happened" source.
- M5. All imports and events are normalized to one internal transaction shape with integer minor-unit amounts, currency, timestamps, source and external references.

**Matching**

- M6. As the system, I automatically match records across sources by reference, amount and date window, with clear rules and tolerances.
- M7. As the system, I support one-to-one and one-to-many/many-to-one matches (for example one bank settlement covering many provider payments).
- M8. As the system, I compute expected settlement (gross, minus fees, minus refunds) and compare it to the bank amount.
- M9. As the system, I handle settlement delay by matching within a configurable date window instead of requiring the same day.
- M10. As the system, I detect duplicate and missing transactions.
- M11. As the system, I handle full and partial refunds as linked records that affect expected settlement.

**Exceptions and resolution**

- M12. As the system, I open a categorized exception for each unresolved discrepancy (amount mismatch, missing in a source, duplicate, unexpected fee, unmatched refund).
- M13. As an Analyst, I can view an exception with all related records and the reasoning behind it.
- M14. As an Analyst, I can manually match records and resolve an exception with a required reason.
- M15. As an Analyst, I can safely unreconcile a manual or automatic match, restoring the underlying records to unmatched.
- M16. As an Analyst, I can assign an exception to a team member and track its status through to resolved.

**Integrity and audit**

- M17. Every automated and manual action is written to an append-only audit trail (who or what, when, before and after, reason).
- M18. Matching and resolution actions are atomic and concurrency-safe: two operators or two workers cannot double-match the same record.
- M19. Background jobs retry with backoff, dead-letter after a limit, and are visible with their status. Failed jobs do not corrupt state and are safe to re-run.

**Access and simulation**

- M20. Role-based access: Viewers read only, Analysts act on exceptions, Admins manage users and configuration.
- M21. A simulator can generate realistic provider and bank activity, including delayed settlements, duplicate webhooks, out-of-order events, mismatched amounts, and injected job failures, through an in-app scenario panel.

### SHOULD have

- S1. Second provider adapter (Flutterwave-like) proving that the engine is provider-agnostic.
- S2. Maker-checker: manual adjustments or write-offs above a threshold (or of a sensitive type) require a second user's approval. Scoped narrowly: one approval flow, applied to write-offs and unreconcile of high-value matches.
- S3. Review queue for medium-confidence match suggestions with accept/reject and confidence explanation.
- S4. Dashboard: matched rate, open exceptions by category and age, unreconciled value, job health.
- S5. Filter, search and sort exceptions and transactions, with pagination suitable for tens of thousands of rows.
- S6. Exception comments and an activity timeline per exception.
- S7. CLI generator for bulk synthetic data and webhook streams (separate from the scenario panel).
- S8. Configurable matching rules stored as data (date window, tolerance, priority), edited by Admins in a simple settings page.
- S9. CSV export of exceptions and reconciliation summaries.
- S11. As an Analyst, I can see whether the worker and each provider's settlement sync are healthy (last successful sync, failures), and a clear banner when the worker is down.
- S12. As an Analyst, I can print or save an exception as a one-page "exception brief" (trail, evidence, timeline, resolution) to attach to an email or give to an auditor.
- S10. As the system, I pull provider settlements on a schedule through the provider's settlement API (Paystack and Flutterwave both expose one), producing the same records as a file import. The simulator provides a mock provider API for this.

### COULD have (later)

- C1. Rule-builder UI for matching rules.
- C2. Multi-currency and FX handling.
- C3. Multi-tenancy.
- C4. Notifications (email/Slack) on assignment or aging exceptions.
- C5. Scheduled auto-imports and SLA tracking on exceptions.
- C6. Period close / lock a reconciliation period.
- C7. Real provider sandbox integration.
- C8. Observability stack (metrics dashboards, tracing).

---

## 4. MVP

**The smallest version still worth showing:** one provider, end to end, with the full reconciliation lifecycle and the reliability story demonstrable through the simulator.

### In

- Auth with three roles.
- Internal payments intake (API/import), one provider adapter (webhooks and file import), bank statement CSV import.
- Normalization to one internal transaction model, with raw payloads retained.
- Matching engine: reference/amount/date-window rules, one-to-one, one-to-many and many-to-one, fee-aware expected settlement, refunds (full and partial).
- Duplicate and missing detection.
- Exceptions: categorization, detail view with evidence, assignment, status workflow, manual match, resolve with reason, unreconcile.
- Immutable audit trail with a viewer.
- Postgres-backed queue, retries, dead-letter state, job status page.
- Concurrency control and idempotency on webhooks, imports and match operations.
- Simulator scenario panel: duplicate webhook, out-of-order events, delayed settlement, amount mismatch, injected job failure, concurrent processing.
- Docker Compose for the whole stack, seed data, automated tests for the core invariants.

### Explicitly out

- Multi-tenancy, multi-currency/FX.
- Second provider adapter (first post-MVP slice; the adapter interface itself is in the MVP).
- Maker-checker (post-MVP SHOULD).
- Rule-builder UI. Rules are configuration in code or a seed table.
- Real provider/bank integrations, PDF statements, OCR.
- Notifications, SLAs, period close.
- General ledger, accounting entries, tax.
- Mobile-specific UI beyond a responsive layout.

---

## 5. Non-functional requirements

**Correctness and integrity (highest priority)**

- Money is integer minor units with currency. No floating point anywhere in the path.
- Reconciliation state changes happen in database transactions with explicit locking or equivalent concurrency control. No double-matched records under concurrent load.
- Webhook and import handling is idempotent (dedupe keys), and safe under replay.
- Out-of-order events converge to the same final state as in-order delivery.
- Audit records are append-only, enforced by database permissions or triggers, and written in the same transaction as the action they describe.
- Failed jobs leave no partial state, and re-running a job is safe.

**Security**

- Server-side authorization on every action, based on role. Never trust the client.
- Webhook HMAC verification with constant-time comparison and replay-window checks.
- Secrets in environment variables, never in the client bundle or repo.
- Input validation on all external input (files, webhooks, forms, query params). Uploaded files are size-limited and parsed defensively.
- CSV injection protection on any exported CSV.
- Rate limiting on auth and webhook endpoints.
- Sessions follow current library best practice (secure cookies, CSRF protection where applicable).

**Privacy**

- Synthetic data only. No real card or personal data. Store only the customer references reconciliation needs, and keep raw payloads in a restricted table.
- Logs never contain secrets or full raw payloads.

**Performance**

- Imports of 50,000 rows complete in a background job without blocking the UI, with visible progress.
- A matching run over a dataset of that size completes in minutes, not hours, and is measured, with indexes justified by actual query plans.
- List views use pagination with stable ordering. No unbounded queries.

**Cost**

- Local development and the full demo run at $0 via Docker Compose.
- Any hosted component is flagged with its cost and a $0 fallback. Prices and limits are verified against provider docs before commitment.

**Accessibility and usability**

- WCAG AA basics: keyboard-operable core flows, visible focus, labelled inputs, sufficient contrast, status not conveyed by color alone.
- Every list and detail view has defined loading, empty and error states.

**Maintainability and testing**

- Domain logic is isolated from HTTP and UI code and unit-testable without a database where possible.
- Integration tests run against a real PostgreSQL instance (not mocks) for matching, locking and idempotency.
- A concurrency test and a replay/duplicate test exist for the core invariants.
- CI runs lint, type-check and tests on every push.

**Operability**

- Structured logs with correlation IDs across request, job and audit entries.
- Health endpoints for the app and worker. Job queue state is inspectable in the UI.

---

## 6. Top 5 risks and unknowns

| # | Risk | Why it matters | Quick early test |
| --- | --- | --- | --- |
| 1 | **Matching semantics are underspecified.** Many-to-one, partial refunds and fee deductions create ambiguous cases, and edge-case rules can balloon. | The matching engine is the heart of the project. Wrong semantics force rewrites. | Before any UI, write a pure function with a table of 20 to 30 hand-written scenarios (the ₦150 example, batched settlement, partial refund, duplicate, late settlement) and their expected outcomes. If the rules can't be stated cleanly, the design isn't ready. |
| 2 | **Concurrency control is harder with Prisma than expected.** Row locking (`SELECT ... FOR UPDATE`, `SKIP LOCKED`) and serializable transactions mean raw SQL, and the Prisma-versus-queue transaction boundary is awkward. | Double-matching and lost updates are the failures the project is supposed to prevent. | One-day spike: two workers try to match the same record at once using the intended approach (Prisma interactive transaction plus `$queryRaw` locking). Run 100 iterations and assert zero double matches. |
| 3 | **Queue and transaction boundary (pg-boss vs BullMQ).** Enqueuing a job atomically with the business write is hard if the queue uses a separate connection or store. | A lost or duplicated job on a failure path breaks the reliability story. | Spike both: enqueue inside a business transaction, kill the worker mid-job, confirm retry, dead-letter and no duplicate effect. Compare against an outbox-table approach. Decision recorded in ARCHITECTURE.md. |
| 4 | **Realistic provider behavior and fee rules.** If simulated payloads and fee logic don't resemble real providers, the project looks naive. Real fee schedules and webhook shapes may differ from what I recall. | Credibility with engineers who have used real providers. | Read the real provider documentation for webhook event types, signature scheme and fee structure. Build the simulator's payload samples from those docs and keep source links in the repo. Verify current details rather than relying on memory. |
| 5 | **Deployment of a long-running worker on a free tier.** Free hosts commonly sleep, cap resources or don't support background processes. | A live demo without a working worker undermines the whole reliability story. | Before building features, deploy a trivial app plus a worker that writes a heartbeat row, and watch it for 48 hours. If free tiers fail, decide between a small paid host and a recorded demo plus local Compose. |

---

## 7. Scope check and recommended cuts

**Too big for a solid result if built at full depth:**

1. **Maker-checker plus configurable rules plus a review queue plus a second provider** together. Each is a good feature, and together they could double the work. Keep the *interfaces* in the MVP and ship these as post-MVP slices in this order: review queue, second adapter, maker-checker, rule settings page.
2. **Full-depth simulator.** Build the scenario panel around six scenarios first (duplicate webhook, out-of-order, delayed settlement, amount mismatch, job failure, concurrent processing). Add the CLI generator after the core works.
3. **Polished dashboard and analytics.** One summary page is enough. Depth belongs in the engine.
4. **Many-to-many matching.** Don't attempt it. One-to-many and many-to-one cover real settlement batching.
5. **Live hosted demo as a launch dependency.** Treat it as a bonus. Docker Compose plus a 2-minute screen recording must be sufficient on their own.

**Do not cut:** idempotency, concurrency tests, append-only audit, retry and dead-letter, and the simulator. These are what distinguish the project from a CRUD app.

**Suggested build emphasis:** roughly 70 percent engine, integrity and tests, and 30 percent UI. Since your frontend strength is already established, reviewers will be looking for the backend depth.

---

## 8. Decisions deferred to ARCHITECTURE.md

- pg-boss vs BullMQ vs an outbox-plus-poller approach, with the transaction-boundary trade-off.
- Prisma boundaries: where raw SQL is required, and how append-only audit is enforced (triggers, restricted DB role, or both).
- Monorepo layout: app, worker, shared domain package.
- Auth library choice.
- Hosting options for app, worker and database, with verified current limits and costs.
- Matching engine design: rule pipeline, confidence scoring, and run model (incremental vs batch).
