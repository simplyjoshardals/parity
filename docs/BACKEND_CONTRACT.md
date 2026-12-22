# BACKEND_CONTRACT.md: what the Parity UI needs from the backend

Status: Draft v1 (Prompt 4, step 4). Mode: NEW PROJECT (nothing built yet). Inputs: DESIGN.md, REQUIREMENTS.md, ARCHITECTURE.md v2.1, DATA_MODEL.md.

This document does three things: (1) fixes the HTTP contract the frontend will build against, (2) lists exactly what changed or must change in DATA_MODEL.md and ARCHITECTURE.md before the backend is built, and (3) lists the demo data the UI needs to look real. Section 9 holds the checklist.

---

## 1. Conventions

| Topic | Rule |
| --- | --- |
| Base path | `/api/v1`. Webhooks live at `/api/webhooks/{provider}` so providers get a stable URL. Better Auth owns `/api/auth/*`. |
| Format | JSON, UTF-8. camelCase keys. |
| Money | `{ "minor": "970000", "currency": "NGN" }`. `minor` is a **decimal string** in kobo. Strings avoid the bigint JSON problem and any precision loss. The client parses with `BigInt`. |
| Identifiers | `id` is a uuid. People-facing resources also carry `number` (integer) and `ref` (`"EXC-0007"`, `"MTH-0123"`, `"IMP-0004"`), produced server-side so there is one source of truth. |
| Time | ISO 8601 UTC with `Z` (`"2026-11-03T13:20:00Z"`). The UI converts to WAT for display (DESIGN.md 4.2). |
| Pagination | Keyset only. Request `?limit=50&cursor=<opaque>`; response `{ "items": [...], "nextCursor": "..." \| null }`. Limit is 1 to 100, default 50. No page numbers, no total counts on large lists (counts come from dedicated summary endpoints). |
| Filtering and sorting | Whitelisted query parameters per endpoint. Sort is fixed per endpoint (newest first unless stated). Unknown parameters are rejected with `VALIDATION_FAILED`. |
| Optimistic concurrency | Mutable resources return `version`. Mutations send `expectedVersion` in the body. A mismatch returns `VERSION_CONFLICT` with the current resource. |
| Idempotency | Creating POSTs accept `Idempotency-Key` (a uuid). The same key and body replays the first response. The same key with a different body returns `IDEMPOTENCY_KEY_REUSED`. Required from the UI on: manual match, resolve, import, comment. |
| Correlation | Every response carries `X-Correlation-Id`. The same id is in error bodies, logs, job payloads and audit rows. The UI shows it in error states. A caller may send its own id; it is used only if it matches `[A-Za-z0-9._-]{1,64}`, otherwise the API generates one (`c-` and 8 hex digits). |
| Errors | RFC 9457 problem details (`application/problem+json`), shape in 1.1. |
| Authentication | Session cookie set by Better Auth, first-party (single origin). No tokens in browser storage. Until sign-in exists (T1.x), every route under `/api/v1` answers `401 UNAUTHENTICATED`; a development-only flag can open them with a warning, and the API refuses to start with it in production (ADR 0008). |
| Authorization | Checked in `application`. The UI hides what a role cannot do, but never relies on that. |
| Rate limits | Sign-in strict, webhooks generous, everything else moderate. `429 RATE_LIMITED` with `Retry-After`. |
| Probes | `GET /healthz` (process alive) and `GET /readyz` (dependencies reachable) sit at the root, outside `/api/v1`, and the proxy does not route them. They need no session and are not for the UI, which uses `/api/v1/ops/health`. `/readyz` answers `503 SERVICE_UNAVAILABLE` when a check fails. |

### 1.1 Problem details shape

```json
{
  "type": "https://parity.example/problems/record-already-matched",
  "title": "Record already matched",
  "status": 409,
  "code": "RECORD_ALREADY_MATCHED",
  "detail": "One or more records are already in an active match in this leg.",
  "correlationId": "c-91ab3f",
  "errors": [{ "path": "items[1].recordId", "code": "ALREADY_MATCHED", "message": "Matched in MTH-0012" }],
  "current": null
}
```

`errors` is present for validation failures and field-level problems. A field error's `code` is an upper-case word: the API uses `UNKNOWN_PARAMETER`, `INVALID_CURSOR`, `REQUIRED` (the value is missing, as against present and wrong) and, for uploads, `TOO_MANY_FILES`, `TOO_MANY_FIELDS`, `FIELD_TOO_LONG` and `DUPLICATE_FIELD` itself, and the validator's own (`INVALID_TYPE`, `TOO_BIG` and so on) for the rest. `current` carries the latest resource on `VERSION_CONFLICT`. Human text lives in `detail`, but the UI branches on `code` only.

### 1.2 Error code catalogue

`packages/contracts/src/errors.ts` holds this table in code, and its test fails if the two disagree.

| Code | HTTP | When | UI behaviour |
| --- | --- | --- | --- |
| `UNAUTHENTICATED` | 401 | No or expired session | Redirect to sign-in with the "session ended" notice |
| `ACCOUNT_DEACTIVATED` | 403 | User has `isActive = false` | Sign-in error "This account has been turned off." |
| `FORBIDDEN` | 403 | Role lacks the action | Inline "Changing this needs the Analyst role." or the 403 page |
| `NOT_FOUND` | 404 | Unknown id (also used for disabled simulator) | 404 page |
| `VALIDATION_FAILED` | 422 | Body or query invalid, including a body that is not valid JSON | Field errors from `errors[]`, summary at top |
| `REASON_REQUIRED` | 422 | Manual match, reverse, void, resolve, reopen without a non-blank reason or note | Field error on the reason field |
| `VERSION_CONFLICT` | 409 | `expectedVersion` is stale | Conflict banner, keep the user's unsaved text |
| `RECORD_ALREADY_MATCHED` | 409 | A record is already in an active match in that leg | Highlight the records in `errors[]`, "Your match was not applied." |
| `RECORD_HAS_ACTIVE_MATCH` | 409 | Void a record or a batch that still has active matches | Consequence sheet lists the matches to unreconcile first |
| `RECORD_VOIDED` | 422 | Matching or exception use of a voided record | Disable the row, explain |
| `LEG_KIND_MISMATCH` | 422 | Items do not fit the leg (for example a bank record in leg 1) | Field error |
| `CURRENCY_MISMATCH` | 422 | Items in different currencies | Field error |
| `RECORD_DUPLICATE` | 409 | Internal payment with an existing external id | "Already recorded as ORD-1001." with a link |
| `DUPLICATE_FILE` | 409 | Same content already imported (not voided) | "This file was already imported on <time> (IMP-0004). Nothing was added." |
| `FILE_TOO_LARGE` | 413 | Over the upload limit (default 25 MiB, ADR 0016 part 3E; confirmed in S3), or any request body over its route's limit | Wizard error |
| `UNSUPPORTED_FILE_TYPE` | 415 | Not CSV or JSON, or any request with a content type its route does not accept | Wizard error |
| `IMPORT_MAPPING_INVALID` | 422 | Required columns unmapped or unparseable | Mapping step highlights columns |
| `EXCEPTION_ALREADY_RESOLVED` | 409 | Action on a resolved exception that requires an open one | Conflict banner |
| `INVALID_TRANSITION` | 422 | Status change not allowed from the current state | Inline message, refresh |
| `LAST_ADMIN` | 409 | Removing or deactivating the last admin | Inline message |
| `IDEMPOTENCY_KEY_REUSED` | 422 | Same key, different body | Developer-facing, generic error |
| `RATE_LIMITED` | 429 | Too many requests | "Slow down for a moment." with a retry time |
| `WEBHOOK_SIGNATURE_INVALID` | 401 | Bad or missing signature (webhook only) | Not shown to users |
| `AUDIT_REQUIRED` | 500 | A change was attempted without an audit row (a bug) | Generic error with reference |
| `SERVICE_UNAVAILABLE` | 503 | A dependency the API needs is down (a `/readyz` check failed) | Generic "try again shortly" error state with the reference |
| `INTERNAL_ERROR` | 500 | Anything else | "Nothing was changed" error state |

---

## 2. Enumerations (mirrored from the database)

| Enum | Values |
| --- | --- |
| `recordKind` | `internal_payment`, `internal_refund`, `provider_payment`, `provider_refund`, `provider_settlement`, `bank_credit`, `bank_debit` |
| `leg` | `internal_to_provider`, `payments_to_settlement`, `settlement_to_bank` |
| `matchStatus` | `active`, `reversed` |
| `matchMethod` | `auto`, `suggestion_accepted`, `manual` |
| `exceptionCategory` | `amount_mismatch`, `missing_in_provider`, `missing_in_bank`, `missing_internal`, `duplicate`, `unexpected_fee`, `unmatched_refund`, `settlement_overdue`, `other` |
| `exceptionStatus` | `open`, `assigned`, `in_progress`, `pending_approval`, `resolved` |
| `resolutionType` | `matched_manually`, `adjusted`, `written_off`, `provider_error`, `bank_error`, `duplicate_confirmed`, `false_positive`, `auto_resolved` |
| `importStatus` | `queued`, `processing`, `completed`, `completed_with_errors`, `failed`, `voided` |
| `importRowOutcome` | `accepted`, `rejected`, `duplicate` |
| `eventStatus` | `received`, `processed`, `awaiting_dependency`, `failed`, `ignored` |
| `role` | `ADMIN`, `ANALYST`, `VIEWER` |
| `trailLinkState` | `matched`, `disputed`, `pending`, `broken`, `unreached`, `na` |

Exception status transitions (enforced server-side; the UI offers only valid ones):

| From | To | Via |
| --- | --- | --- |
| `open` | `assigned` | assign |
| `assigned` | `in_progress`, `open` (unassign) | status, assign(null) |
| `in_progress` | `assigned`, `resolved` | status, resolve |
| `open`, `assigned`, `in_progress` | `resolved` | resolve (note and type required) |
| `resolved` | `open` | reopen (note required, `reopenedCount` increments) |
| any non-resolved | `pending_approval` | reserved for maker-checker (post-MVP) |

---

## 3. Endpoints by screen

Roles: V = Viewer, A = Analyst, D = Admin (each includes the roles to its right in this order: V then A then D means V can, A can, D can). "Any" means any authenticated user.

### 3.1 Session and shell

| Method and path | Roles | Purpose |
| --- | --- | --- |
| `POST /api/auth/*` | public | Better Auth sign-in, sign-out, password change (owned by the library). The library also serves `GET /api/auth/get-session`, and it and the sign-in response carry the raw session token in the body; T1.1 decides whether that stays reachable |
| `GET /api/v1/me` | Any | `{ id, name, email, role, permissions: string[] }`. `permissions` is a convenience for hiding buttons |
| `GET /api/v1/ops/health` | Any | Strip data: `{ api, worker: { state, lastSeenAt }, sync: [{ accountId, name, state, lastSuccessAt, lastError }], jobs: { failed, dead, oldestWaitingSeconds } }`. Worker is `down` when no heartbeat in 30s. Polled every 15 to 30s |
| `POST /api/v1/demo/session` | public, only when `DEMO_MODE=true` | Creates a session for the read-only demo Viewer without exposing credentials |

### 3.2 Today

| Method and path | Roles | Purpose |
| --- | --- | --- |
| `GET /api/v1/dashboard/summary?from=&to=` | Any | The three rulers, exception counts and ageing, the chase list. Shape and rules in section 5 |

### 3.3 Records

| Method and path | Roles | Notes |
| --- | --- | --- |
| `GET /api/v1/records` | Any | Filters: `kind`, `accountId`, `q` (reference or external id), `from`, `to`, `minAmount`, `maxAmount`, `leg` with `state` (`unmatched`, `matched`, `disputed`), `voided` (`exclude` default, `include`, `only`). Each item carries `trail` (section 4) |
| `GET /api/v1/records/{id}` | Any | Facts, `attrs`, the matches and exceptions that involve it, `trail` (large). Never raw provider payloads |
| `GET /api/v1/records/{id}/history` | Any | Audit entries for the record and its matches (keyset) |
| `POST /api/v1/records` | A | Intake of internal payments or refunds (origin `api`). Errors: `RECORD_DUPLICATE`, `VALIDATION_FAILED` |
| `POST /api/v1/records/{id}/void` | A | `{ reason }`. Errors: `RECORD_HAS_ACTIVE_MATCH`, `REASON_REQUIRED` |

Until T2.x, `GET /api/v1/records` is the minimal version (T0.8, ADR 0008). It accepts only `limit` and `cursor`, excludes voided records, orders newest first with ties broken by id, and returns each record **without `trail`** (`RecordRowSchema` in `packages/contracts`). Every filter in the table is rejected with `VALIDATION_FAILED` and a field error `UNKNOWN_PARAMETER` until the slice that adds it. A cursor this API did not issue, or one that was altered, is a field error `INVALID_CURSOR` at path `cursor`.

Record list item:

```json
{
  "id": "…", "kind": "bank_credit", "accountId": "…", "accountName": "Operations account",
  "reference": "stl_002", "externalId": "bnk-0002",
  "amount": { "minor": "970000", "currency": "NGN" },
  "net":    { "minor": "970000", "currency": "NGN" },
  "occurredAt": "2026-11-03T13:20:00Z", "valueDate": "2026-11-03",
  "voided": false,
  "trail": { "ownStage": 4, "summary": "Bank discrepancy of ₦150.00",
             "links": [ { "leg": "internal_to_provider", "state": "matched" },
                        { "leg": "payments_to_settlement", "state": "matched" },
                        { "leg": "settlement_to_bank", "state": "disputed", "difference": { "minor": "-15000", "currency": "NGN" }, "matchId": "…", "exceptionId": "…" } ] }
}
```

`reference` and `valueDate` are `null` when the record has none. `trail.ownStage` is `null` for a `bank_debit`, which has no place on the trail (section 4.1), and `trail.links` always has three entries, one per leg, so the UI can draw three links for every record. The schema is `RecordListItemSchema` in `packages/contracts`.

### 3.4 Matches

| Method and path | Roles | Notes |
| --- | --- | --- |
| `GET /api/v1/matches` | Any | Filters: `leg`, `status`, `method`, `hasDifference`, `from`, `to`, `q` |
| `GET /api/v1/matches/{id}` | Any | Items grouped by side with sign and allocated amounts, `expected`, `actual`, `difference`, `confidence`, ruleset version, run, reason, reversal info, linked exception, `version` |
| `POST /api/v1/matches` | A | Manual match: `{ leg, items: [{ recordId, side, sign?, allocated }], reason, exceptionId? }`. The server computes expected and actual from the leg semantics (DATA_MODEL.md section 3). A difference is allowed (and returned), a non-blank reason is required. Errors: `RECORD_ALREADY_MATCHED`, `RECORD_VOIDED`, `LEG_KIND_MISMATCH`, `CURRENCY_MISMATCH`, `REASON_REQUIRED` |
| `POST /api/v1/matches/{id}/reverse` | A | Unreconcile: `{ reason, expectedVersion }`. Response includes `effects`: freed record ids, reopened and newly raised exception ids. Also available as a dry run, `?dryRun=true`, which the consequence sheet uses to list what will change |

### 3.5 Exceptions

| Method and path | Roles | Notes |
| --- | --- | --- |
| `GET /api/v1/exceptions` | Any | Filters: `status` (multi), `category`, `priority`, `assigneeId` (`me`, `none`, uuid), `overdue`, `ageMinDays`, `q`. Sort: priority then age. Items include `trail` |
| `GET /api/v1/exceptions/{id}` | Any | Summary, status, assignee, difference, evidence records (with trails), linked match, resolution, `version` |
| `GET /api/v1/exceptions/{id}/timeline` | Any | Merged audit entries and comments, newest or oldest first (`?order=`), keyset |
| `POST /api/v1/exceptions/{id}/assign` | A | `{ assigneeUserId \| null, expectedVersion }` |
| `POST /api/v1/exceptions/{id}/status` | A | `{ to: "in_progress" \| "assigned" \| "open", expectedVersion }`. Errors: `INVALID_TRANSITION` |
| `POST /api/v1/exceptions/{id}/resolve` | A | `{ resolutionType, note, matchId?, expectedVersion }`. `matched_manually` requires `matchId`. Errors: `REASON_REQUIRED`, `EXCEPTION_ALREADY_RESOLVED`, `VERSION_CONFLICT` |
| `POST /api/v1/exceptions/{id}/reopen` | A | `{ note, expectedVersion }` |
| `POST /api/v1/exceptions/{id}/comments` | A | `{ body }`. Append-only, no edit or delete |
| `GET /api/v1/exceptions/summary` | Any | Counts for tabs: open, mine, unassigned, overdue |

Timeline item:

```json
{ "kind": "audit", "at": "2026-11-05T08:12:06Z",
  "actor": { "type": "job", "label": "worker:matching", "userId": null },
  "action": "exception.opened", "entity": { "type": "exception", "id": "…", "ref": "EXC-0001" },
  "reason": null, "after": { "category": "amount_mismatch", "difference": "-15000" } }
{ "kind": "comment", "at": "2026-11-05T08:40:00Z",
  "actor": { "type": "user", "label": "Ana Okoye", "userId": "u_ana" }, "body": "Asked the bank about the 150.00." }
```

The client turns `action` plus `after` into a sentence from one shared mapping table in `packages/contracts`, so copy stays consistent and testable. Unknown actions render as the raw action code.

### 3.6 Imports

| Method and path | Roles | Notes |
| --- | --- | --- |
| `POST /api/v1/imports/preview` | A | Multipart `file`, `accountId`. Nothing is stored. Returns `{ format, columns, sampleRows (10), suggestedMapping, estimatedRows, issues[] }` |
| `POST /api/v1/imports` | A | Multipart `file`, `accountId`, `mapping`. Returns `202 { id, ref, status: "queued" }`. Errors: `DUPLICATE_FILE`, `FILE_TOO_LARGE`, `UNSUPPORTED_FILE_TYPE`, `IMPORT_MAPPING_INVALID` |
| `GET /api/v1/imports` | A | List with status and counts |
| `GET /api/v1/imports/{id}` | A | Status, progress (`totalRows`, `acceptedRows`, `rejectedRows`, `duplicateRows`), timestamps, uploader, `version` |
| `GET /api/v1/imports/{id}/rows?outcome=&cursor=` | A | Per-row results with reason codes and the raw row |
| `POST /api/v1/imports/{id}/void` | A | `{ reason }`. Errors: `RECORD_HAS_ACTIVE_MATCH` (lists them) |

### 3.7 Events, operations, audit

| Method and path | Roles | Notes |
| --- | --- | --- |
| `GET /api/v1/events` | A | Filters: `status`, `type`, `accountId`, `q`. Parsed payload only. The raw body is not readable through the API by design |
| `GET /api/v1/events/{id}` | A | Parsed payload, headers subset, processing history |
| `POST /api/v1/ops/events/{id}/reprocess` | D | Audited. Only for `failed` events |
| `GET /api/v1/ops/jobs/summary` | D | Queue counts by state |
| `GET /api/v1/ops/jobs?state=` | D | Failed and dead-letter jobs with error and retry count |
| `POST /api/v1/ops/jobs/{id}/retry` | D | Audited |
| `GET /api/v1/ops/runs` | A | Matching runs with counts and status |
| `POST /api/v1/ops/runs` | A | Start a run for a scope |
| `GET /api/v1/ops/sync` | A | Settlement sync state per provider |
| `POST /api/v1/ops/sync/{accountId}/run` | D | Trigger a pull now |
| `GET /api/v1/audit` | Any | Filters: `entityType`, `entityId`, `actorUserId`, `action`, `from`, `to`, `correlationId`. Keyset |

Job state names and the queue-statistics source were confirmed in Spike 2 (T0b.11). The states are `created`, `retry`, `active`, `completed`, `cancelled` and `failed`. "Dead letter" is not a state but a separate queue, so `GET /ops/jobs?state=` filters on a queue and a state together. Counts are read with SQL grouped by state on the `pgboss` job table, not with pg-boss's `getQueueStats`. The response shape above is unchanged.

### 3.8 Simulator (404 unless `SIMULATOR_ENABLED=true`)

| Method and path | Roles | Notes |
| --- | --- | --- |
| `GET /api/v1/simulator/scenarios` | D | Six scenarios: duplicate webhook, out-of-order events, delayed settlement, amount mismatch, job failure, concurrent processing |
| `POST /api/v1/simulator/runs` | D | `{ scenario, seed, params }` returns `202 { id }` |
| `GET /api/v1/simulator/runs`, `GET /api/v1/simulator/runs/{id}` | D | Status, steps, links to the records it created |
| `POST /api/v1/simulator/faults` | D | `{ jobName, mode: "fail_next" \| "delay", remaining, delayMs?, ttlMinutes }` |
| `GET /api/v1/simulator/faults`, `PATCH /api/v1/simulator/faults/{id}` | D | List active faults, cancel one by setting `remaining` to 0 |

### 3.9 Admin

| Method and path | Roles | Notes |
| --- | --- | --- |
| `GET/POST/PATCH /api/v1/admin/users` | D | Create, change role, deactivate (sets `isActive = false` and revokes sessions). Error: `LAST_ADMIN`. Custom routes, not the Better Auth admin plugin (ADR 0016, 3C). A deactivated user is refused at sign-in and on every request |
| `GET/POST/PATCH /api/v1/admin/accounts` | D | Source accounts |
| `GET /api/v1/admin/rulesets`, `POST /api/v1/admin/rulesets/{id}/activate` | D | Read versions and activate one. Editing rules is post-MVP |

### 3.10 Webhooks

| Method and path | Auth | Notes |
| --- | --- | --- |
| `POST /api/webhooks/{provider}` | Signature | Returns `200 {}` for accepted and duplicate events. `401` for a bad signature, `413` for an oversize body, `404` for an unknown provider. Never calls the provider back inline |

---

## 4. The trail (how the API derives it)

The UI draws four nodes (Order, Charge, Settlement, Bank) and three links (the three legs). The API returns the link states, so the frontend never recomputes business rules.

### 4.1 Applicability by record kind

| Record kind | Own stage | Notes |
| --- | --- | --- |
| `internal_payment` | 1 (Order) | Walks forward through legs 1, 2 and 3 |
| `provider_payment` | 2 (Charge) | Leg 1 backward to the order, legs 2 and 3 forward |
| `provider_settlement` | 3 (Settlement) | Leg 2 backward to its payments, leg 3 forward to the bank |
| `bank_credit` | 4 (Bank) | Leg 3 backward, then legs 2 and 1 backward |
| `internal_refund`, `provider_refund` | 1 or 2 | Leg 1 as a pair, leg 2 as a deduction, leg 3 is `na` |
| `bank_debit` | none | Whole trail `na` |

### 4.2 Link state rules (evaluated per link, in this order)

1. **`disputed`**: an active match in this leg has `difference ≠ 0`, or an open exception exists whose evidence includes a record in this link's pair, or whose `match_id` is a match in this leg.
2. **`matched`**: every relevant record on the left of the link has an active match in this leg and all of them have difference 0.
3. **`pending`**: no active match and the record is still inside the expected window (from the active ruleset: for example one day for leg 1, the settlement `due_date` plus the configured window for leg 3).
4. **`broken`**: no active match and the window has passed.
5. **`unreached`**: an upstream link is `pending`, `broken` or absent, so this link cannot be evaluated yet. Rendered like `na` with the accessible text "not reached".
6. **`na`**: the stage does not apply to this record kind.

`summary` is a one-sentence accessible description, built server-side from the states and amounts.

### 4.3 Performance requirement

A page of 50 records, each with a trail, must return in under 200ms at the 95th percentile with 100,000 records and about 110,000 active match items. Implement with lateral joins and no per-row queries. This is a **risk in slice S2**: measure it with the 120k-record dataset from the data-model performance check, and fall back to computing the trail only for visible columns or caching if it misses.

---

## 5. Dashboard summary

`GET /api/v1/dashboard/summary?from=2026-11-01&to=2026-12-01` (period defaults to the current week in WAT).

```json
{
  "period": { "from": "2026-11-01T00:00:00Z", "to": "2026-12-01T00:00:00Z" },
  "rulers": [
    { "leg": "internal_to_provider",   "agreed": {"minor":"4300000","currency":"NGN"}, "disputed": {"minor":"0","currency":"NGN"},       "waiting": {"minor":"250000","currency":"NGN"} },
    { "leg": "payments_to_settlement", "agreed": {"minor":"3492250","currency":"NGN"}, "disputed": {"minor":"0","currency":"NGN"},       "waiting": {"minor":"295500","currency":"NGN"} },
    { "leg": "settlement_to_bank",     "agreed": {"minor":"1916250","currency":"NGN"}, "disputed": {"minor":"985000","currency":"NGN"}, "waiting": {"minor":"591000","currency":"NGN"} }
  ],
  "exceptions": {
    "open": 4, "unassigned": 4, "overdue": 0,
    "valueAtStake": { "minor": "...", "currency": "NGN" },
    "byCategory": { "amount_mismatch": 1, "duplicate": 1, "missing_in_provider": 1, "missing_in_bank": 1 },
    "ageBuckets": [ { "label": "0-1d", "count": 2 }, { "label": "2-3d", "count": 1 }, { "label": "4-7d", "count": 1 }, { "label": "8d+", "count": 0 } ]
  },
  "chase": [ { "id": "…", "ref": "EXC-0001", "summary": "Settlement short by ₦150.00", "priority": 1, "createdAt": "…", "difference": {"minor":"-15000","currency":"NGN"}, "trail": { } } ]
}
```

The example numbers above are the **hand-computed totals for the seed dataset**, and the exact query below is checked against them by the test suite.

### 5.1 Definitions

- **Agreed:** sum of `expected_minor` over active matches in the leg with difference 0.
- **Disputed:** sum of `expected_minor` over active matches in the leg with difference ≠ 0.
- **Waiting:** value of left-side records with **no active match in this leg**: `amount_minor` for internal payments in leg 1, `net_minor` for provider payments in leg 2, `net_minor` for provider settlements in leg 3.
- **Anchor:** a match is counted in the period of its **earliest left-side record's `occurred_at`**, and waiting records by their own `occurred_at`. This keeps one leg consistent inside a period.
- **Not summed across legs.** The same payment appears in several legs, so the three rulers must never be added together. The headline sentence uses `exceptions.open` and `exceptions.valueAtStake` (the sum of absolute differences over open exceptions), which count each exception once.
- Refunds net into leg 2 (negative-sign items) and appear in leg 1 as their own matched pairs. Unmatched refunds are not part of "waiting" and are covered by `unmatched_refund` exceptions.

### 5.2 The query (tested)

```sql
WITH left_anchor AS (
  SELECT i.match_id, min(r.occurred_at) AS anchor
  FROM match_item i JOIN source_record r ON r.id = i.source_record_id
  WHERE i.side = 'left' GROUP BY i.match_id),
matched AS (
  SELECT m.leg,
         coalesce(sum(m.expected_minor) FILTER (WHERE m.difference_minor = 0), 0)  AS agreed,
         coalesce(sum(m.expected_minor) FILTER (WHERE m.difference_minor <> 0), 0) AS disputed
  FROM match m JOIN left_anchor a ON a.match_id = m.id
  WHERE m.status = 'active' AND a.anchor >= $1 AND a.anchor < $2
  GROUP BY m.leg),
waiting AS (
  SELECT 'internal_to_provider'::match_leg AS leg, coalesce(sum(r.amount_minor), 0) AS waiting
  FROM source_record r
  WHERE r.kind = 'internal_payment' AND r.voided_at IS NULL AND r.occurred_at >= $1 AND r.occurred_at < $2
    AND NOT EXISTS (SELECT 1 FROM match_item i WHERE i.source_record_id = r.id AND i.leg = 'internal_to_provider' AND i.is_active)
  UNION ALL
  SELECT 'payments_to_settlement'::match_leg, coalesce(sum(r.net_minor), 0)
  FROM source_record r
  WHERE r.kind = 'provider_payment' AND r.voided_at IS NULL AND r.occurred_at >= $1 AND r.occurred_at < $2
    AND NOT EXISTS (SELECT 1 FROM match_item i WHERE i.source_record_id = r.id AND i.leg = 'payments_to_settlement' AND i.is_active)
  UNION ALL
  SELECT 'settlement_to_bank'::match_leg, coalesce(sum(r.net_minor), 0)
  FROM source_record r
  WHERE r.kind = 'provider_settlement' AND r.voided_at IS NULL AND r.occurred_at >= $1 AND r.occurred_at < $2
    AND NOT EXISTS (SELECT 1 FROM match_item i WHERE i.source_record_id = r.id AND i.leg = 'settlement_to_bank' AND i.is_active))
SELECT w.leg, coalesce(m.agreed, 0) AS agreed, coalesce(m.disputed, 0) AS disputed, w.waiting
FROM waiting w LEFT JOIN matched m USING (leg)
ORDER BY w.leg;
```

---

## 6. Freshness and polling

| Data | Strategy |
| --- | --- |
| Import progress | Poll `GET /imports/{id}` every 2s while `queued` or `processing`, stop on a final status |
| Health strip | Poll `/ops/health` every 15 to 30s, plus on window focus |
| Today | Refetch every 30s and on window focus |
| Lists (records, matches, exceptions, events) | Refetch on window focus and after any mutation on the same screen. No background polling |
| Exception detail | On focus, and after any mutation. A `VERSION_CONFLICT` response shows the conflict banner |
| Simulator run | Poll every 2s while running |
| Ops jobs | Poll every 10s while the Ops screen is open |

Realtime push (SSE or WebSocket) is deliberately out of scope for the MVP.

---

## 7. Authorization summary

Viewer: read everything except imports, events, ops, simulator and admin (those screens are hidden and their endpoints return 403). Analyst: all Viewer access plus imports, events, runs, sync status, and every write on records, matches and exceptions. Admin: everything, plus users, accounts, rules, jobs, simulator, faults. Maker-checker rules (a creator can never approve their own adjustment) are enforced both in `application` and by the database CHECKs that already exist.

---

## 8. Changes to DATA_MODEL.md and ARCHITECTURE.md

### 8.1 Already applied and tested

Migration `0013_ui_contract.sql` (in `db-kit`, DATA_MODEL.md section 4.13), with 9 new checks (84 total, all passing):

| Change | Why the UI needs it |
| --- | --- |
| `number` identity column on `exception`, `match`, `import_batch` | Readable references (`EXC-0007`) instead of uuids |
| `provider_sync_state` table | "Last successful settlement sync" on Today and Ops |
| `worker_heartbeat` table | The "worker down" strip. The worker writes a row about every 10s. The API reads it |
| Grants | API reads both. Only the worker writes them |
| Ruler query verified | Exact totals asserted against the seed |

### 8.2 To add when you build the review queue (SHOULD S3). Not applied, not tested.

```sql
CREATE TYPE suggestion_status AS ENUM ('pending', 'accepted', 'rejected', 'expired');

CREATE TABLE match_suggestion (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number             bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  leg                match_leg NOT NULL,
  run_id             uuid REFERENCES matching_run(id),
  ruleset_id         uuid REFERENCES matching_ruleset(id),
  confidence         numeric(4,3) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  currency           char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  expected_minor     bigint NOT NULL,
  actual_minor       bigint NOT NULL,
  difference_minor   bigint GENERATED ALWAYS AS (actual_minor - expected_minor) STORED,
  rationale          jsonb NOT NULL DEFAULT '{}',          -- which rules fired, for the "why" panel
  status             suggestion_status NOT NULL DEFAULT 'pending',
  decided_by_user_id text REFERENCES "user"(id),
  decided_at         timestamptz,
  decision_note      text,
  resulting_match_id uuid REFERENCES match(id),
  version            integer NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'pending') = (decided_at IS NULL))
);
CREATE TABLE match_suggestion_item (
  suggestion_id    uuid NOT NULL REFERENCES match_suggestion(id) ON DELETE CASCADE,
  source_record_id uuid NOT NULL REFERENCES source_record(id),
  side             match_side NOT NULL,
  sign             smallint NOT NULL DEFAULT 1 CHECK (sign IN (1, -1)),
  allocated_minor  bigint NOT NULL CHECK (allocated_minor > 0),
  PRIMARY KEY (suggestion_id, source_record_id)
);
```

It will also need grants, an audit-required guard, a version trigger, and tests, following the pattern in migrations 0010 and 0012.

### 8.3 Edits to apply to ARCHITECTURE.md

1. **Section 3.9 / new "Operations endpoints":** the API serves `/ops/health`, `/ops/jobs*`, `/ops/runs`, `/ops/sync`. The worker writes `worker_heartbeat` every ~10s and updates `provider_sync_state` after each settlement pull.
2. **Section 3.3 (contract):** adopt this document's conventions (money as strings, keyset pagination, `expectedVersion`, `Idempotency-Key`, `X-Correlation-Id`, problem details with the code catalogue above).
3. **Section 3.4 (auth):** add `GET /api/v1/me` (with `permissions`) and the optional `POST /api/v1/demo/session` guarded by `DEMO_MODE`.
4. **Section 6 (security):** add a Content-Security-Policy for the frontend, and state that the API never exposes `provider_event_raw` or `import_batch_file` contents.
5. **Section 9 (spikes):** Spike 2 also confirms the job-state names and the queue-statistics source used by `/ops/jobs*`. Spike 3 also confirms the admin user-management approach.
6. **Slice S2 risk:** the trail derivation performance requirement (section 4.3).

These are applied to ARCHITECTURE.md as an "Amendments from the UI contract" block (see the end of section 0 in that file).

---

## 9. Seed and demo data the UI needs

| Need | Specification |
| --- | --- |
| Demo users | Four, created through Better Auth (not SQL): an Admin, two Analysts, a Viewer. A script `scripts/seed-users` creates them from environment values. Never real emails |
| Realistic volume and spread | A simulator-generated dataset covering about 30 days: about 6,000 orders, at least 25 open exceptions across **every category** and priorities 1 to 4, ages spread from 0 to 14 days, 6 resolved, 3 assigned to different users, a handful of reversed matches, one voided import, duplicate webhook events (about 2%), 3 parked refunds, 2 failed jobs, one failing sync (so Ops has something to show) and healthy ones |
| Mix (illustrative) | About 92% clean, 3% fee deviations, 2% late settlements (2 to 5 days), 1% missing at provider, 1% duplicate charges, 0.5% partial refunds, 0.5% missing at bank |
| Deterministic | Seeded generator, so screenshots and tests are reproducible |
| Worker heartbeat | Present while the demo runs |
| Reset | A script, not a button (facts are immutable by design): drop and recreate the schema, reseed. Allowed only when `DEMO_MODE=true`, never in production |
| Demo Viewer | Read-only, rate-limited, one-click sign-in through `POST /demo/session` so no password is shown. Only on the hosted demo |
| Small dataset | `seed_dev.sql` (29 records, 4 exceptions) stays for fast tests and Storybook-style state pages |

---

## 10. Open items

| Item | Settle in |
| --- | --- |
| Job state names and queue-stats source for `/ops/jobs*` | Settled in Spike 2 (T0b.11); see ARCHITECTURE.md section 3.7 |
| Queue and transaction boundary: pg-boss with transactional enqueue, or an outbox table with a relay | Settled in Spike 2 (T0b.12): pg-boss with transactional enqueue, the outbox with a relay to `boss.send` is the tested fallback (ADR 0018). No endpoint or response shape changes |
| Admin user management approach (Better Auth admin plugin or custom routes) and how `isActive` blocks sessions | Settled in Spike 3 (T0b.3): custom routes; a sign-in hook, a per-request check and session deletion (ARCHITECTURE.md section 3.4) |
| Trail derivation performance on 100k records | T2.3 |
| Prisma 7 handling of identity columns added by migration 0013 | Settled in T0.4: `db pull` models them as `autoincrement()` |
| Date-window and settlement-window values in the ruleset JSON | T4a.4 |
| Upload size limit | Default 25 MiB (ADR 0016, 3E); confirmed against real files in T3.12 |
| Whether the 30-day demo dataset is generated inside the simulator or by a separate script | T13.9 |
