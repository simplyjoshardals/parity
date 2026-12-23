# ARCHITECTURE.md: Financial Operations & Reconciliation Platform

Status: Draft v2.1 (standalone Fastify API, Better Auth confirmed, verification pass against official sources done on 30 Nov 2026). Inputs: REQUIREMENTS.md v1. Next: DATA_MODEL.md (Prompt 3). Spike results folded in on 22 Dec 2026 (T0b.14).

Verification status of every external claim is in section 10. Anything marked unverified must be confirmed in the spikes or at the time of the decision.

Three technical spikes (section 9) are part of this architecture and must run before it is considered final. All three have run and passed (16 to 21 Dec 2026); the outcomes are in section 9.

---

## 0. What changed from v1, and why it matters

**Decision:** The HTTP backend is a standalone Node.js API built on **Fastify**, separate from Next.js. Next.js becomes a frontend-only application. The worker remains a separate process. The shared `application`, `domain` and `db` layers are unchanged.

| Area | v1 | v2 |
| --- | --- | --- |
| Deployables | web (UI plus thin HTTP), worker | **web (UI only), api (Fastify), worker**, plus a reverse proxy |
| Where HTTP handlers live | Next.js route handlers and server actions | `apps/api` (Fastify plugins) |
| Webhook endpoint | Next.js route handler | Fastify plugin with its own raw-body parser |
| Mutations from the UI | Server actions or route handlers | HTTP calls to the API only. No server actions for mutations |
| Database access from Next.js | Possible (shared packages) | **Forbidden by package boundaries.** Next.js never imports `db` or `application` |
| Auth | Library inside Next.js | **Better Auth** inside the API; Next.js consumes the session through the API |
| Frontend/backend contract | Implicit (shared types in one app) | **Explicit:** shared Zod contracts plus a generated OpenAPI document |
| Extra test surface | None | API integration tests via Fastify `inject()`, plus a cross-process Playwright flow |

### Significant trade-offs of this change

1. **More moving parts (cost).** Three processes and a proxy instead of two processes. More Docker, CI, health checks, environment variables and hosting surface. Mitigation: one Compose file, one shared build pipeline, and the full system still runs locally with one command.
2. **Session and cookie handling across two servers (risk).** The browser, the Next.js server and the API all touch authentication. Mitigation: serve both behind one origin (reverse proxy in Compose and production, a Next.js rewrite in dev), so cookies stay first-party and CORS is not needed. Details in 3.4.
3. **No Server Actions for mutations (DX loss, integrity gain).** Every mutation goes through the API, which is also what the CLI simulator, tests and any future client use. There is exactly one enforcement point for authorization, validation and audit.
4. **Extra network hop for server-rendered data (latency, small).** Server components that fetch data call the API over the internal network. Acceptable at this scale. Interactive tables fetch client-side anyway.
5. **Contract drift risk (new class of bugs).** The frontend and API are now separately deployable, so they can disagree. Mitigation: Zod schemas in one shared package feed both the Fastify validators and the frontend types, and CI fails if the generated OpenAPI changes without an updated client.
6. **Free-tier hosting becomes harder.** Two always-on processes (API and worker) instead of one. A Next.js frontend can still sit on a free static/serverless host, but the API and worker then need an always-on host, and cross-origin concerns return unless the host proxies `/api`. This reinforces the v1 recommendation of a small VPS with Docker Compose for any live demo.
7. **Stronger portfolio story (benefit).** A separate API with explicit contracts, a typed plugin architecture, problem-details errors and a worker is exactly the shape reviewers recognize as "real backend". It also removes any doubt that business logic is hiding in framework glue.

### Corrections and new findings from the v2.1 verification pass

These came from reading the official docs and they change the design:

1. **Settlements are not webhook events.** Paystack's documented webhook event list has no settlement event, and Flutterwave exposes settlements through its Settlements API. Settlement data must be *pulled* (provider API or dashboard export) or imported from a file. This adds a settlement-sync flow (Flow E) and changes what the simulator must emulate.
2. **Flutterwave v4 does sign the body, and its payload carries a timestamp.** Earlier I wrote that neither provider has a signed timestamp. That holds for Paystack and Flutterwave v3, but not Flutterwave v4 (section 6).
3. **Paystack's own sample verifies `JSON.stringify(req.body)`, not raw bytes.** Hashing raw bytes is still the safer approach, but it is our hardening. The `t.` plus raw-body construction was verified on real test-mode captures on 16 Dec 2026 (Spike 3).
4. **pg-boss's transactional worker does not enlist Prisma.** The transaction it opens is its own; Prisma writes in the handler are not inside it. The design therefore uses ordinary workers with idempotent handlers (section 3.7).
5. **Pin Prisma 7.** Better Auth's docs state that Prisma 8 is not supported by its adapter yet. As of 4 Dec 2026 npm's `prisma` tag resolves to a Prisma 8 release candidate (8.0.0-rc.39) while `@prisma/client` and `@prisma/adapter-pg` still resolve to 7.10.1, so an unpinned install mixes major versions. pg-boss's Prisma adapter also requires Prisma 7 or newer with `@prisma/adapter-pg`.
6. **Correction (2 Dec 2026): Paystack's current docs DO document the newer `Paystack-Signature` header, with a signed timestamp.** An earlier version of this file called it third-party only and out of scope. That was wrong: I had read Paystack's older documentation pages, and the current v2 page documents it fully (`t=<unix>,v1=<kid>:<hex>`, HMAC-SHA512 over `t.` plus the raw body, a dedicated `whsec_` signing secret, a 300-second tolerance, rotation). The design now treats it as the **primary** scheme. `X-Paystack-Signature` is documented as deprecated and kept only as a fallback. Section 6 and the verification log are corrected, and the Paystack test-mode retry schedule is corrected too (hourly for 10 hours, not 72).
7. **Node.js:** Node 26 became Active LTS on 28 Oct 2026, Node 24 moved to Maintenance LTS, and Node 20 is end of life.

### Amendments from DATA_MODEL.md (Prompt 3)

1. Schema layout is `public` (application) plus `pgboss`, not `app`.
2. The core uniqueness index is `(source_record_id, leg)`, not `source_record_id`.
3. Audit protection is stronger: TRUNCATE is blocked too, and a deferred guard requires an audit row in the same transaction for any change to a match, exception or adjustment.
4. Spike 1 gains a fifth strategy (advisory locks).
5. The API database role can write raw webhook bodies and uploaded files but not read them; row level security stops the API from creating provider or bank records.

### Amendments from the UI contract (Prompt 4)

1. **Operations endpoints.** The API serves `/ops/health`, `/ops/jobs*`, `/ops/runs` and `/ops/sync`. The worker writes `worker_heartbeat` about every 10 seconds and updates `provider_sync_state` after each settlement pull (migration 0013).
2. **Conventions.** Adopt BACKEND_CONTRACT.md section 1 in section 3.3: money as decimal strings, keyset pagination, `expectedVersion`, `Idempotency-Key`, `X-Correlation-Id`, problem details with the code catalogue.
3. **Session endpoints.** Add `GET /api/v1/me` (with `permissions`, a UI convenience only) and the optional `POST /api/v1/demo/session`, enabled only when `DEMO_MODE=true`.
4. **Security.** The frontend needs a Content-Security-Policy, and the API never exposes `provider_event_raw` or `import_batch_file` contents.
5. **Spikes.** Spike 2 also confirms pg-boss job state names and the queue-statistics source behind `/ops/jobs*`. Spike 3 also confirms the admin user-management approach and captures real signed webhook fixtures (scenario 10).
6. **Risk added to the build.** Trail derivation latency (BACKEND_CONTRACT.md 4.3) is a risk in slice S2.
7. **Web app.** The frontend design is in FRONTEND_ARCHITECTURE.md: server-first rendering with client islands, no Server Actions, one typed API client with two fetchers.

---

## 1. Architecture overview

### Shape

One repository (pnpm monorepo), four runnable pieces, one PostgreSQL database.

| Part | Responsibility |
| --- | --- |
| **web** (Next.js App Router) | UI only. Pages, components, client-side data fetching, server components that call the API. No database access, no business rules, no secrets other than the API's internal URL. |
| **api** (Fastify) | All HTTP: authentication, authorization checks, request validation, webhook ingestion, file upload, response shaping, OpenAPI. Calls `application` use cases. Enqueues jobs. |
| **worker** (Node.js) | Runs background jobs: event processing, imports, matching runs, simulator jobs, maintenance. Same `application`, `domain`, `db` packages. |
| **PostgreSQL** | System of record. Hosts the job queue (pg-boss), enforces integrity (constraints, partial unique indexes, append-only audit protection). |
| **proxy** (Caddy or similar) | Single public origin: `/api/*` to the API, everything else to web. TLS in hosted setups. |
| **simulator** (library plus CLI) | Deterministic provider and bank activity, delivered through the real signed webhook endpoint and the real file-import endpoint. |

### Internal layering

```
apps/web                 Next.js frontend (UI only)
apps/api                 Fastify HTTP layer: plugins, routes, hooks
apps/worker              Job handlers
apps/simulator-cli       CLI over packages/simulator
        |
packages/application     use cases: own the transaction boundary,
                         authorization, audit writes, job enqueueing
        |
packages/domain          pure TypeScript: money, matching, settlement math,
                         state machines. No I/O.
        |
packages/db              Prisma schema, migrations, repositories,
                         raw-SQL locking helpers, pg-boss wiring

packages/contracts       Zod schemas for every API request, response, error
                         and job payload. Used by api, worker, web, simulator.
```

Rules:

1. `domain` imports nothing from other packages.
2. `application` is the only layer that opens transactions, enqueues jobs or writes audit records.
3. Fastify route handlers and job handlers are both thin callers of `application`. A match applied from the UI and by a worker run the same code.
4. Authorization is enforced in `application` via an `authorize(actor, action, resource)` policy, not only in Fastify hooks.
5. **`apps/web` may import only `packages/contracts` (types and schemas), never `application`, `domain` or `db`.** Enforced with lint boundary rules and by not listing those packages in its dependencies. Both are tested in `tools/lint`.

### Component diagram

```mermaid
flowchart LR
  subgraph Clients
    UI[Browser]
    PROV[Provider / Simulator<br/>signed webhooks]
    CLI[Simulator CLI]
  end

  PX[Reverse proxy<br/>single origin]

  subgraph Web[apps/web - Next.js]
    FE[Frontend: pages,<br/>client fetching]
  end

  subgraph Api[apps/api - Fastify]
    PL[Plugins: auth, rate limit,<br/>validation, webhooks, uploads]
  end

  subgraph Core[Shared packages]
    CON[contracts<br/>Zod schemas]
    APP[application<br/>use cases, transactions, authz, audit]
    DOM[domain<br/>matching, money, settlement]
    DBP[db<br/>Prisma plus raw SQL locking]
  end

  subgraph Worker[apps/worker - Node]
    JH[Job handlers]
  end

  PG[(PostgreSQL<br/>app tables, audit log, pg-boss queue)]

  UI --> PX
  PROV --> PX
  CLI --> PX
  PX -->|/| FE
  PX -->|/api/*| PL
  FE -.->|server-side calls, forwards cookie| PL
  PL --> APP
  JH --> APP
  APP --> DOM
  APP --> DBP
  DBP --> PG
  JH <-->|fetch / complete jobs| PG
  FE --> CON
  PL --> CON
```

---

## 2. Key data flows

### Flow A: Provider webhook to reconciled record

```mermaid
sequenceDiagram
  participant P as Provider (or simulator)
  participant A as api: webhook plugin
  participant DB as PostgreSQL
  participant K as worker
  P->>A: POST /api/webhooks/{provider} (raw body, signature header)
  A->>A: Buffer parser keeps RAW bytes, verify signature (constant-time)
  A->>DB: BEGIN
  A->>DB: INSERT provider_event ... ON CONFLICT (provider, dedupe_key) DO NOTHING
  alt row inserted (new event)
    A->>DB: enqueue process-event job (same transaction)
  else duplicate
    A->>A: no-op
  end
  A->>DB: COMMIT
  A-->>P: 200 OK (also for duplicates)
  K->>DB: fetch process-event job
  K->>DB: BEGIN, lock provider transaction row
  K->>DB: apply event to projection (monotonic, order-tolerant), write audit
  K->>DB: enqueue match-candidates job, COMMIT
  K->>DB: matching run claims records (FOR UPDATE SKIP LOCKED), applies match or opens exception
```

Signature verification, validation and insert-plus-enqueue run in the **API**. Projection updates and matching run in the **worker**. The provider (or simulator) is the only third party.

### Flow B: Statement import to exceptions

1. Analyst uploads a CSV in the browser. The API (`@fastify/multipart` with strict size and file-count limits) validates type and size, stores the content, creates an `import_batch` and enqueues `import-file`.
2. The worker parses in streaming chunks, applies the saved column mapping, validates each row with the shared Zod schema, and inserts normalized `source_records`. Per-row outcomes go to `import_rows`. Progress is updated per chunk.
3. On completion the worker enqueues a matching run scoped to the new records.
4. The browser polls the batch status endpoint and renders per-row results.

### Flow C: Manual match and unreconcile

1. The browser calls `POST /api/v1/matches` with record ids and a reason.
2. The API authenticates, validates the body against the shared schema and calls `application.applyManualMatch`.
3. In one transaction: authorize, lock records in ascending id order (`SELECT ... FOR UPDATE`), re-check they are unmatched, insert match and items, update statuses and the exception, write audit, commit.
4. Unreconcile marks the match reversed (never deletes), releases records, reopens or creates exceptions and writes audit.

### Flow D: Browser request to API (new in v2)

1. Browser loads the app from the single origin (proxy sends `/` to web).
2. Client-side fetches go to `/api/v1/...` on the same origin. The session cookie is first-party, sent automatically.
3. Server components in Next.js call the API at its internal URL and forward the incoming `cookie` header, so the API sees the same session and applies the same authorization.
4. The API's authentication hook resolves the session to an `Actor { userId, role }` and passes it into every `application` call.

### Flow E: Settlement sync (pull, new in v2.1)

Providers do not push settlements. The platform pulls them.

1. A scheduled job (`pg-boss` schedule) per provider calls the provider's settlement endpoints with a stored API credential: Paystack `GET /settlement` and the transactions of a settlement; Flutterwave `GET /v3/settlements` and `/v3/settlements/{id}` (v4 has an equivalent settlement resource).
2. The worker normalizes each settlement into a `provider_settlement` record (gross or total processed, fees, refund and chargeback deductions, net or effective amount, status, settlement or due date, and the list of included transactions).
3. Settlement lines are linked to already-known provider payments (leg 2). Missing or extra lines become exceptions.
4. The same normalizer is used for a manually imported settlement export (CSV or JSON from the dashboard), so imports and API sync produce identical records.
5. The simulator exposes a mock provider API implementing the same endpoints, so the sync job runs unchanged against simulated data.

### Three-leg reconciliation model

```
Internal payment  <->  Provider payment        (1:1, by reference/amount/time)
Provider payments  ->  Provider settlement      (many:1, batch with fees and refunds)
Provider settlement <-> Bank credit             (1:1, expected net vs actual)
```

The ₦10,000 example: leg 1 matches ₦10,000 to ₦10,000, leg 2 allocates it into a settlement with a ₦150 fee (expected net ₦9,850), and leg 3 compares expected ₦9,850 to the bank's ₦9,700 and opens an exception for the ₦150 difference.

---

## 3. Tech decisions

### 3.1 Repository and runtime layout

- **Recommend:** pnpm workspaces monorepo (`apps/*`, `packages/*`), TypeScript strict, **Node 24 LTS** as the pinned baseline, with Node 26 (Active LTS since 28 Oct 2026) added to the CI matrix (T0.5 runs Node 24 only; the Node 26 job is deferred to T13.14). Constraints verified: Fastify 5 needs Node 20 or newer, pg-boss needs Node 22.12 or newer, Node 22 reaches end of life on 30 Apr 2027, and Node 20 is already end of life. Prisma 7 and Better Auth support for Node 26 is not verified, which is why 24 is the baseline.
- **Alternatives:** separate repositories per app (more isolation, but shared packages become published artifacts, which is overkill); Turborepo on top of pnpm.
- **Why:** The API and worker must share domain and DB code. Workspaces make boundaries physical and visible.
- **Build note:** shared packages are consumed as TypeScript source in development (via `tsx`) and built with `tsup` or `tsc` for production images. ESM versus CommonJS mismatches are the most common monorepo time sink, so pick ESM everywhere and settle it in the first hour. **Settled in T0.1 (ADR 0001):** ESM with `module: NodeNext`; TypeScript pinned to 6.0.3 because `typescript-eslint` does not support TypeScript 7 yet; one pnpm catalog in `pnpm-workspace.yaml` holds every shared tool version.
- **Change my mind if:** workspace tooling costs more than it saves in week one.

### 3.2 API framework: Fastify evaluation

**Recommendation: Fastify 5.**

| Criterion | Fastify | Express 5 | NestJS | Hono |
| --- | --- | --- | --- | --- |
| Schema-driven validation and serialization | Built in (JSON Schema; Zod via type provider) | None built in | Via pipes and class-validator or Zod add-ons | Via validators and middleware |
| Typed routes from schemas | Yes, via type providers | Manual | Via decorators and DTO classes | Yes, via validators |
| Plugin encapsulation (scoped parsers, hooks) | First-class | Middleware ordering only | Modules and DI | Middleware |
| Logging | Pino integrated | Add-on | Add-on or built-in logger | Add-on |
| Testing without a network | `inject()` built in | `supertest` add-on | Test module plus supertest | `app.request()` |
| Raw body for HMAC verification | Scoped content-type parser per plugin | Needs verify callback on a global parser | Needs raw-body configuration | Available |
| Hiring-market recognition | Moderate | Highest | High in enterprise roles | Growing |
| Learning curve for you | Moderate | Low | Highest | Low |

Why Fastify fits this project specifically:

- **Webhook raw body.** Signature verification requires the exact raw bytes. Fastify lets you register a `Buffer` content-type parser **inside the webhook plugin only**, so every other route keeps normal JSON parsing. That is a clean, testable solution to a classic bug.
- **Schema-first contracts.** Validation, TypeScript types and OpenAPI come from the same Zod schemas in `packages/contracts` (via `fastify-type-provider-zod` and `@fastify/swagger`). Version note: Fastify 5 requires full JSON schemas including the `type` property for plain JSON Schema usage, and type providers were split into separate validator and serializer types. Check the current compatibility of the Zod provider with your Zod major version before starting.
- **Encapsulation matches the layering.** Plugins (auth, webhooks, uploads, matches, exceptions, admin) are scoped modules with their own hooks, which mirrors the use-case structure.
- **`inject()`** makes API integration tests fast and network-free against a real Postgres.
- **Security plugins** exist as maintained packages (`@fastify/helmet`, `@fastify/cors`, `@fastify/rate-limit`, `@fastify/multipart`).

Honest trade-offs:

- **Express** is more familiar to many interviewers and has the largest ecosystem, but gives you none of the schema discipline for free.
- **NestJS** is probably the most recognized backend framework in in-house job listings, and its DI could host the `application` layer. It also brings decorators, DI container concepts and conventions that overlap with the layering you already have, and it will slow you down. If hiring signal matters more than architecture clarity, it is a legitimate alternative. I would still pick Fastify and be able to explain why.
- **Hono** is lightweight and modern, but with a smaller ecosystem for the exact needs here (multipart, rate limiting, auth integration).
- Fastify's plugin system and `decorate`/`register` ordering rules have a learning curve. Budget a day to get comfortable, and use Spike 3 to de-risk it.

**Change my mind if:** Spike 3 shows the Zod type provider or auth integration creating friction beyond a day, or you decide NestJS exposure is a priority. Spike 3 did not show that (T0b.5).

**Settled in T0.6 (ADR 0006):** pinned `fastify` 5.12.8, `@fastify/helmet` 13.2.0 and `fastify-plugin` 6.0.1 in the catalog. `buildApp()` in `apps/api/src/app.ts` registers the plugins and never listens; `server.ts` is the only process entry. The request id comes from a validated `genReqId` and the logs name it `correlationId`. Errors are RFC 9457 problem details from one handler, and no exception message reaches a response. Fastify's built-in Ajv coerces types and reports only the first error (ADR 0006, consequences); T0b.15 replaced it with the Zod compilers.

**Settled in T0b.5 (ADR 0016, part 3E):** pinned `fastify-type-provider-zod` 7.0.0, `@fastify/swagger` 9.9.5, `@fastify/multipart` 10.1.9 and `openapi-types` 12.1.3. The provider's validator replaces Ajv on routes that declare Zod schemas, so there is no coercion and every failing field is reported. `apps/api` moved to it in T0b.15 (22 Dec 2026): `buildApp()` sets both compilers, routes declare their schemas, and the temporary access gate is an `onRequest` hook because schemas are validated before `preHandler`. Three traps: Fastify's `bodyLimit` does not apply to multipart routes; busboy needs its `limit` event, not `truncated`, to stop early; `isResponseSerializationError` throws on a primitive.

### 3.3 Frontend and API contract

- **Recommend:** `packages/contracts` contains Zod schemas for request bodies, query params, responses, error problem objects and job payloads. The API uses them as Fastify schemas. The frontend uses their inferred types and a thin typed fetch client (`apps/web/lib/api`) that validates responses in development.
- **OpenAPI:** generated from the same schemas with `@fastify/swagger`. Served in non-production for exploration. A CI step regenerates it and fails if the committed copy is stale (not built yet: the document and the check are T13.14).
- **Errors:** RFC 9457 problem details (`application/problem+json`) with stable machine-readable `code` values (for example `RECORD_ALREADY_MATCHED`, `VERSION_CONFLICT`, `FORBIDDEN`, `VALIDATION_FAILED`). The UI branches on `code`, never on message text. This directly serves the later UI work, which must tell error states apart.
- **Versioning:** all routes under `/api/v1`.
- **Pagination:** cursor-based with stable ordering on all list endpoints.
- **Alternatives:** tRPC (excellent DX but couples frontend and backend and removes a language-neutral API, which hurts the simulator, CLI and portfolio story); GraphQL (overkill here); generated clients via `openapi-typescript` (a good later upgrade if drift bites).
- **Change my mind if:** shared Zod types prove awkward for response shaping, in which case generate the client from OpenAPI instead.

**Settled in T0.7 (ADR 0007):** `zod` 4.6.7 pinned. `packages/contracts` has one entry point, and the API and the web app import the same schemas for money (a decimal string that rejects every float), problem details, keyset pagination and the record list item. The error code table lives there too, for all 26 codes, and a test checks it against `BACKEND_CONTRACT.md` in both directions. Request schemas are strict and response schemas strip unknown fields. Ids use `z.guid()`, because `z.uuid()` rejects some ids that Postgres accepts.

**Settled in T0.8 (ADR 0008):** `GET /api/v1/records` is the first endpoint. It answers `RecordRowSchema` (the list item without `trail`, which T2.1 and T2.2 derive) with keyset pagination on `(occurred_at, id)`. Timestamps stay text from the database to the cursor, because a JavaScript `Date` would round microseconds. Money becomes a string in one place, `routes/records/map.ts`. The cursor is opaque, unsigned and strictly validated. Until sign-in exists, routes call a temporary `requireAccess` gate: refused with 401 unless `ALLOW_UNAUTHENTICATED_DEV` is exactly `true`, warned on every request, and refused at startup in production. Rule 4 (authorisation in `application`) is bent on purpose until the first use case arrives with the first write. Index to resolve in T2.3: `source_record_list` leads with `kind`, so an unfiltered newest-first list cannot use it.

### 3.4 Authentication and sessions: Better Auth (decided)

- **Decision:** Better Auth runs **inside the API** (Fastify), uses the Prisma adapter, owns the session tables in Postgres and sets an `HttpOnly`, `Secure`, `SameSite=Lax` session cookie. Roles (`ADMIN`, `ANALYST`, `VIEWER`) live on the user.
- **Verified from Better Auth's docs:**
  - There is an official Fastify integration guide: a catch-all route forwards each request to `auth.handler` as a Fetch `Request` (headers converted with `fromNodeHeaders`), and routes read the session with `auth.api.getSession({ headers: fromNodeHeaders(request.headers) })`.
  - ES modules are required (the guide lists ESM as a prerequisite), which matches the ESM-everywhere decision in 3.1.
  - The Prisma adapter is a separate package, `@better-auth/prisma-adapter`. The documented setup uses Prisma 7, `@prisma/adapter-pg` and an explicit client output path. **Prisma 8 is not supported yet.** The Better Auth CLI can generate the Prisma schema but does not run migrations (you migrate with Prisma).
  - The docs are published per version (1.6, and a 1.8 beta). Pin the stable release, not the beta.
- **Settled in Spike 3 (T0b.2 to T0b.6, ADR 0016):**
  - Pinned: `better-auth` and `@better-auth/prisma-adapter` 1.7.30, `@fastify/rate-limit` 11.3.0. The schema generator is the `auth` package.
  - `role` and `isActive` are additional user fields (`input: false`), enforced by project code: a session-create hook refuses a deactivated user, every request checks both, and deactivating deletes the user's sessions. The admin plugin was rejected. An admin creates users through the library's internal adapter, which is not a documented API, so re-check it on upgrades. Sign-up is disabled in production (`disableSignUp`).
  - `session.cookieCache` stays off, or logout and deactivation stop being server-side.
  - `get-session` and the sign-in response carry the raw session token in the JSON body, although the cookie is `HttpOnly`. `/api/v1/me` returns named fields only. Whether `get-session` stays reachable is decided in T1.1.
  - The base path stays `/api/auth`. The bridge re-serialises the parsed JSON body for `auth.handler`.
  - Rate limiting is `@fastify/rate-limit` on the auth catch-all, with Better Auth's limiter off. It reads `request.ip`, never `X-Forwarded-For` directly. The figures are placeholders until T1.4.
  - `TRUST_PROXY` names the proxy's address or range, never `true` or a hop count.
  - Behind TLS the cookie is renamed `__Secure-better-auth.session_token`. `Secure` follows the base URL alone, so production also sets `useSecureCookies: true`.
- **Single origin:** the reverse proxy serves web and API on one origin (`/api/*` to the API; a Next.js rewrite in development). First-party cookies, no CORS, a simpler CSRF story. Set Better Auth's base URL and trusted origins to that public origin. CORS stays disabled in the API.
- **Next.js consumption:** server components forward the incoming `cookie` header as received to the API (`GET /api/v1/me`), calling it directly at `API_INTERNAL_URL`; the proxy is only on the browser's path. Route protection in Next.js is for UX redirects only. **Authorization is always enforced in the API and `application`.**
- **Fastify authentication hook:** resolves the session through `auth.api.getSession`, builds an `Actor { userId, role }` and passes it into every `application` call. The policy check runs in `application`.
- **Auth tables:** Better Auth's tables live in the same database. Prisma owns the schema, so DATA_MODEL.md must include the Better Auth tables as generated and then extended with our role field. Do not hand-edit generated tables without re-generating.
- **Alternatives (not chosen):** separate origins with CORS; bearer or JWT tokens in browser storage (rejected: XSS exposure); hosted auth such as Clerk; Auth.js.
- **Change my mind if:** Spike 3 shows the Fastify integration or the Prisma 7 adapter cannot satisfy the cookie, role and test requirements. It did satisfy them.

### 3.5 Database access: Prisma plus raw SQL

- **Recommend:** Prisma for schema, migrations and ordinary queries. Hand-written SQL (`$queryRaw`) inside `packages/db` for locking, `SKIP LOCKED` claims, append-only audit enforcement and bulk operations. Triggers, partial unique indexes and role grants live in custom SQL migrations.
- **Alternatives:** Drizzle or Kysely, or raw `pg`.
- **Why:** Prisma is in your stack. The reconciliation guarantees come from constraints and locks in SQL, not from the ORM.
- **Version pins (verified):** use **Prisma 7** (`prisma@7`, `@prisma/client@7`, `@prisma/adapter-pg@7`). Install them explicitly, because the `prisma` tag now resolves to a Prisma 8 release candidate (8.0.0-rc.39 on 4 Dec 2026) that Better Auth's adapter does not support, while the other two packages still resolve to 7.10.1 and an unpinned install would mix majors. **Pinned in T0.3 at 7.10.1 for all three (ADR 0003).** Prisma 7 needs an explicit client output path and a `prisma.config.ts`. pg-boss's Prisma adapter requires Prisma 7 or newer with `@prisma/adapter-pg`. **Settled in T0.3 (ADR 0003):** the generated client lives in `packages/db/src/generated/prisma` (gitignored, rebuilt on install); the Prisma CLI reads `MIGRATION_DATABASE_URL` (owner login) through `prisma.config.ts`; the app passes `DATABASE_URL` (API login) to the driver adapter in `packages/db/src/client.ts`. **Settled in T0.4 (ADR 0004):** partial indexes need the `partialIndexes` preview feature, so the Prisma version stays pinned.
- **Interactive transactions (verified):** defaults are `maxWait` 2000 ms and `timeout` 5000 ms, configurable per call. `isolationLevel` supports `Serializable` on PostgreSQL (the default is `ReadCommitted`). A write conflict or deadlock surfaces as error `P2034`, which the docs show retrying. Prisma's docs warn to keep transactions short.
- **Change my mind if:** Spike 1 shows Prisma interactive transactions are awkward under contention. Then move the matching write path to Kysely or raw `pg` inside `packages/db` only. It did not (T0b.8).

### 3.6 Database

- **Recommend:** PostgreSQL 17 or newer in Docker (pg-boss requires 13 or newer; its transactional-worker timeout uses `transaction_timeout`, available on 17 and newer). Compose pins `postgres:17.12` (T0b.14), the version Spike 2 was measured on. One database: application tables in `public` (see DATA_MODEL.md), and pg-boss in its own `pgboss` schema. Workers use a **direct** (non-transaction-pooled) connection.
- **Extension and privileges (verified for pg-boss in T0b.11, on PostgreSQL 16 and on the Compose PostgreSQL 17.12):** pg-boss needs **neither** the `pgcrypto` extension **nor** `CREATE` on the database. Infrastructure creates the schema once, owned by `recon_owner` (`CREATE SCHEMA pgboss AUTHORIZATION recon_owner`). A privileged migration step then logs in as the owner login, runs `SET ROLE recon_owner`, installs pg-boss with `createSchema: false`, creates the queues and grants the runtime roles data privileges only. Without `createSchema: false`, `start()` fails with `permission denied for database` even when the schema exists. The API and worker run with runtime roles that cannot create or drop anything. The exact grants are in `spikes/spike-2-queue/src/privileges.ts`.
- **Why:** Locks, partial unique indexes, triggers and roles are native Postgres features. Transaction-mode poolers interfere with long-lived worker behavior.
- **Connection budget (new in v2):** two processes now hold pools (API and worker) plus pg-boss's own pool. Size each deliberately and document the total against the database's connection limit (T3.6).

### 3.7 Background jobs: pg-boss (decided, Spike 2)

- **Recommend:** **pg-boss** (docs site showed 12.40.0 on 30 Nov 2026; pin the exact version you test). Enqueue from the API and worker inside the business transaction with the per-call `db` option (`fromPrisma(tx)`), and write **idempotent handlers**, because delivery is at-least-once.
- **Verified facts that shape the design:**
  - Requirements: Node 22.12 or newer, PostgreSQL 13 or newer.
  - The ORM adapters work per call (`boss.send(..., { db: fromPrisma(tx) })`). If the ORM transaction rolls back, the pg-boss operations done through it roll back too.
  - `fromPrisma` cannot be used as the constructor-level `db` while `migrate` or `supervise` are enabled (both default to true), because Prisma rejects multi-statement queries. So pg-boss keeps its **own connection pool** (via a connection string), and Prisma transactions are passed in per call. Budget both pools.
  - Constructor flags `supervise`, `schedule` and `migrate` all default to true. The API instance sets all three to false (send-only). The worker runs with `supervise` on and `migrate` and `schedule` off. A send-only instance **still needs `start()`** (confirmed in T0b.11): `send` throws `Database not opened` without it, even with `db: fromPrisma(tx)`.
  - A **transactional worker** (`work(name, { transactional: true }, handler)`) commits the handler's writes with the job's completion, but the handler receives pg-boss's own transaction (an `executeSql` interface), **not a Prisma transaction**. The transaction stays open as long as the handler runs.
  - A dashboard package (`@pg-boss/dashboard`) and a CLI for migrations exist.
  - The project site states it is maintained by one person. That is a dependency risk to record in an ADR.
- **Design consequence:** do **not** use transactional workers with Prisma code. Handlers use ordinary workers: do the work in their own short Prisma transaction guarded by an idempotency key, then let pg-boss mark the job complete. A crash between the two causes a retry that is a no-op. Long work (imports) is chunked into many short jobs.
- **Alternatives:** BullMQ plus Redis (dual-write gap unless you build an outbox); custom outbox plus poller (maximum control, reimplements retries, backoff, dead-lettering).
- **Trade-offs:** queue traffic competes with application queries; less widely known than BullMQ; single-maintainer risk; the extra privileged install step (an owner-run migration installs pg-boss and creates its queues; it is built in T3.6).
- **Settled in T0b.9 (Spike 2 part 2A, `spikes/spike-2-queue/RESULT.md`; the ADR is ADR 0018, T0b.12):** pg-boss is pinned at **12.40.1** (pnpm catalog), with Prisma 7.10.1 and `@prisma/adapter-pg` 7.10.1. Enqueue inside `prisma.$transaction` with `db: fromPrisma(tx)` works as designed: commit leaves the row and the job, and a rollback after `send` leaves neither (checked with plain SQL from a second connection). A `send` that fails rolls the business row back with it, and a `send` made without `db` leaves an orphan job after rollback, so the `db` option is what joins the transaction. Two things the design must now respect: a queue has to be created (`createQueue`) before the first `send`, and `send` can return `null`, which the enqueue helper treats as a failure that aborts the transaction.
- **Settled in T0b.10 (Spike 2 part 2B, `spikes/spike-2-queue/RESULT.md`):** the design consequence above holds. A worker killed with SIGKILL after writing the effect but before completing the job has its job returned after expiry, and the retry skips the effect because of the idempotency key (keyed by the business reference, not the job id). Four things the design must now respect. (1) A `singletonKey` alone does not dedupe on a standard queue; it needs `singletonSeconds` (a fixed time slot, not a sliding window) or a queue policy, so queue dedupe is best effort and the unique business key plus the idempotent handler are the guarantee. (2) `boss.retry()` on a failed job leaves its dead-letter copy alive, giving two live jobs; the audited retry (T11) requeues from the dead-letter copy, with the send and the cancel in one transaction (`requeueDeadLetter`). (3) Crash recovery takes the queue's `expireInSeconds` plus up to one supervisor interval (default 60 s), so both are per-deployment settings (T0b.11). (4) A dead-letter copy carries the full error and stack trace, which the ops page must not show raw.
- **Settled in T0b.11 (Spike 2 part 2C, `spikes/spike-2-queue/RESULT.md`; run on PostgreSQL 16 and on the Compose PostgreSQL 17.12):** (1) A Prisma write inside a transactional handler commits at once on its own connection and survives the job's failure; only `tx.executeSql` is atomic with the job. A transactional handler holds one connection in an open transaction for as long as it runs (a 30 s handler held it for 29.9 s with no timeout and no error). The design consequence above holds. (2) **Modes:** `provision` (owner: migrates, creates queues), `worker` (supervises; no migration, no cron, no reindex) and `send_only` (all off). All three use `createSchema: false`. (3) **Queue creation is an owner step:** the API role is refused `createQueue`, so queues are created by the privileged migration, not by worker start-up. (4) **Pools:** pg-boss's default pool is 10 (the `pg` default); we set 2 for the API and 4 for the worker. 200 simultaneous webhook-shaped requests with a Prisma pool of 5 and a pg-boss pool of 2 were all accepted, with peaks of 5 and 1 connections, and one order and one job per request. A send that joins the Prisma transaction uses Prisma's connection, not pg-boss's. A deliberately starved pool (1) refused requests with clean 503s and still left orders and jobs matching. (5) **`/ops/jobs` source:** the states are `created`, `retry`, `active`, `completed`, `cancelled` and `failed`; dead letter is a queue, not a state. Counts are read with SQL grouped by state on `pgboss.job`, which the API role can already do. `getQueueStats` is not used: when its cache is stale it re-counts and writes, so the API role is refused only some of the time. (6) **Process separation:** stopping the worker leaves the API accepting (202) with jobs waiting in `created`; a restarted worker drains them with no API process running. Still per-deployment and not chosen here: the supervisor interval and `expireInSeconds` (set in T3.6).
- **Settled in T0b.12 (Spike 2 part 2D, `spikes/spike-2-queue/RESULT.md`; ADR 0018, Accepted):** **pg-boss with transactional enqueue is chosen.** An outbox that runs the work itself (claim with `FOR UPDATE SKIP LOCKED` and a lease, retry, backoff, dead letter, requeue) passes the same crash, retry and requeue scenarios, but needs about 55 percent more owned code than the pg-boss path (472 lines against 304, before the scheduler T9.3 needs and retention) and drained a backlog slower in every one of 14 pairs of runs (4 workers: 42 to 52 percent slower on the project stack, PostgreSQL 17.12, four runs; 15 to 34 percent in three sandbox runs; 1 worker varies more, 6 to 52 percent). It enqueues 13 to 30 percent faster, and commit-to-effect latency is bound by the poll interval on both sides (the outbox's p50 was 48 to 99 ms higher in three of the four project-stack runs). The fallback below is built and tested: the relay is 17 lines on top of the outbox, and a relay that dies after `send` sends twice, which the idempotent handler absorbs (a `singletonKey` equal to the outbox row id is a best-effort second layer). Building the outbox also showed what it would leave to us: lease expiry, a dead-letter rule for a crash on the last allowed attempt, a guard against a worker that lost its lease, retention, scheduling and queue statistics.
- **Open (T9.3): scheduling.** T9.3 needs a pg-boss schedule per provider, but every mode above has scheduling off and Spike 2 never exercised it. T9.3 tests it and picks the process that runs it.
- **Change my mind if (Spike 2):** the Prisma adapter cannot reliably join the interactive transaction, or the send-only instance misbehaves. Then use an outbox table written in the business transaction with a relay that calls `boss.send` (built and tested in T0b.12, ADR 0018).

### 3.8 Concurrency control

- **Recommend, in layers:** (1) `SELECT ... FOR UPDATE` in ascending id order, `SKIP LOCKED` for worker claims; (2) re-check state after locking; (3) a partial unique index on active match items by `(source_record_id, leg)` so the database rejects a record in two active matches **within the same leg** (a provider payment is legitimately active in two different legs; see DATA_MODEL.md); (4) a version column on matches and exceptions for optimistic UI checks, surfaced as `VERSION_CONFLICT` (source records are immutable and have none).
- **Alternatives:** `SERIALIZABLE` with retry on `40001`; optimistic-only with retry.
- **Change my mind if:** Spike 1 shows deadlocks or heavy contention under locking.

**Settled in T0b.8 (ADR 0017):** layers 1 to 3 stand, with strategy 1 (ordered `FOR UPDATE`, re-check, the unique index as the net). Measured on PostgreSQL 17 with 10,000 attempts at 2, 4, 8 and 16 workers: no double match in any run, no retry and no failure for strategy 1, and the highest throughput at 16 workers (632 attempts/s, p99 73 ms). Advisory locks are correct but ran at about half that and are the fallback. `SERIALIZABLE` with retry needed 0.9 retries per answer at 16 workers and lost 506 of 10,000 attempts at 5 retries (p99 1.2 s). Optimistic version works but needs a mutable column on `source_record`. Index only matched every attempt once the index was dropped, so the index is the net and not a strategy. Add a layer: every matching transaction sets `lock_timeout` below Prisma's transaction timeout, because Prisma's `timeout` does not interrupt a lock wait. The error classifier must read a `40001` raised at commit (a bare `DriverAdapterError`) as well as `P2034`, and `55P03`.

### 3.9 Webhook processing and settlement ingestion

- **Recommend:** persist every verified webhook as an immutable `provider_event` (raw body, selected headers, dedupe key, received_at). Derive current provider transaction state through a monotonic state machine. Events that reference an unseen parent (a refund before its charge) are parked as `awaiting_dependency` and re-applied when the parent arrives.
- **What arrives by webhook (verified):** Paystack documents `charge.success`, refund events (`refund.pending`, `refund.processing`, `refund.processed`, `refund.failed`), transfer events and dispute events. Flutterwave sends `charge.completed` and related events. **Neither documents a settlement webhook**, so settlements come through the pull flow (Flow E) or file import.
- **Fastify specifics:** the webhook plugin registers a `Buffer` content-type parser for `application/json` scoped to that plugin, enforces a small body limit, is **not** wrapped in `fastify-plugin` (that would remove the scoping and apply the raw parser to every route), and verifies the signature before any JSON parsing. It returns 200 for duplicates and for accepted events, and does the real work in the worker. Both providers say to acknowledge quickly and avoid long tasks in the handler, and both treat any non-200 as a failed delivery.
- **Provider retry behavior (verified):** Paystack, with no 200 response: live mode retries every 3 minutes for the first 4 tries, then hourly for up to 72 hours (test mode: hourly for 10 hours, with a 30-second timeout per attempt). Flutterwave: retries 3 times at 30-minute intervals, and requests time out after 60 seconds. The simulator reproduces both schedules, because redelivery and delay are the point of the duplicate and out-of-order scenarios.
- **Dedupe keys:** Paystack's official page does not document a unique delivery id. The placeholder key is SHA-256 of the raw body, with `event` plus `data.id` as the readable form: a dashboard resend sends identical bytes with a new signature (one resend observed, 16 Dec 2026). It stays a placeholder until a retry after a failure has been seen (T8.2). Flutterwave v4 payloads carry `webhook_id` (prefix `wbk_`), `type`, `timestamp` and `data.id`; `webhook_id` may identify the webhook and not the event, so it is **not** yet a dedupe key (T8.2). v3 payloads carry `event` and `data.id` (the docs also suggest comparing status). **The signature is never a dedupe key:** Paystack re-signs every retry and resend with a new timestamp.
- **Re-verification before trust:** for charge events, Flutterwave's docs recommend re-querying its transaction verification endpoint and checking status, amount, currency and `tx_ref` before acting; this is a necessary compensating control for v3's unsigned body. Treat the webhook as a notification, not as proof.
- **Alternative:** update provider rows directly from each event. Simpler, but loses replay and order-convergence tests.

### 3.10 Matching engine

- **Recommend:** a pure pipeline in `packages/domain`: candidate generation (reference, amount range, date window), scoring (reference equality, amount within tolerance, date proximity, fee-adjusted amount), decision (auto-apply when above threshold and unambiguous, otherwise review suggestion). Rules and thresholds are data (a config table with seeds), no editing UI in the MVP.
- **Run model:** incremental runs triggered by new records, plus on-demand batch runs for a scope. Each run has an id, is idempotent and resumable, and reports counts.
- **Change my mind if:** candidate retrieval is slow at 50,000 records. Then move candidate generation into SQL with supporting indexes.

### 3.11 Validation

- **Recommend:** Zod schemas in `packages/contracts`, used for API inputs and outputs, webhook payloads, import rows and job payloads. One source for runtime validation and types.

### 3.12 Testing

- **Recommend:**
  - Vitest unit tests for `domain` (table-driven scenarios).
  - Integration tests for `application` against a real PostgreSQL (Testcontainers or Compose) with no database mocks.
  - **API tests with Fastify `inject()`** for routes, authentication, authorization matrix, validation errors, webhook signature and raw-body handling, upload limits.
  - Property-style tests for invariants (shuffled event order converges, replay is a no-op).
  - One Playwright flow across proxy, web, API and worker.
- **Why:** the claims are about correctness under concurrency and replay, which only real-database tests can prove.

### 3.13 Logging and observability

- **Recommend:** Pino (Fastify's built-in logger) in the API and the same logger configuration in the worker. A correlation id is generated or accepted at the edge, logged on every line, carried in job payloads and stored on audit rows. `/healthz` (process alive) and `/readyz` (database reachable) on the API, and on the worker once it serves HTTP (not in T0.15: until then its liveness signal is the `worker_heartbeat` row, ADR 0015). On the API they are root paths outside `/api/v1` that the proxy does not route, and a caller's correlation id is accepted only if it matches `[A-Za-z0-9._-]{1,64}` (built in T0.6, ADR 0006). A job-status page backed by pg-boss tables. Redact secrets and raw payloads in logs. Full metrics and tracing are post-MVP.

### 3.14 Simulator

- **Recommend:** deterministic scenario scripts driven by a seeded random generator. The CLI and the scenario panel call the **real** public endpoints: signed webhooks to `/api/webhooks/{provider}` and statement files to the import endpoint. The scenario panel calls Admin-only endpoints that enqueue simulator jobs. Fault injection (fail the next N jobs of a type, add handler delay) uses a `fault_injections` table consulted by a job wrapper, active only when `SIMULATOR_ENABLED=true`.
- **Why:** the reliability demo is only convincing if every fault travels through production code paths.

---

## 4. Third-party services and cost

The MVP needs **no paid or third-party service**. Everything runs locally with Docker Compose.

| Component | Local | Hosted demo (optional) | Notes and what to verify |
| --- | --- | --- | --- |
| PostgreSQL | Docker | Managed Postgres or same VPS | Verify free-tier storage, connection caps and auto-pause behavior. Pausing or low connection caps affect two always-on processes. |
| Next.js frontend | Docker or `pnpm dev` | Static/serverless host or container | Frontend-only, so serverless hosting is now feasible. It must proxy `/api/*` to keep one origin. |
| Fastify API | Docker | Always-on container or VPS | Long-lived Node process. Free tiers that sleep need HTTP traffic to wake, which delays webhook handling. |
| Worker | Docker | Always-on container or VPS | The constraint that decides hosting, as in v1. |
| Reverse proxy | Caddy in Compose | Same | Open source. |
| Auth library | None | None | Open source. |
| Provider and bank | Simulated, including a mock provider settlement API | Simulated | Real provider docs are used only to model payloads, signatures, settlements and fees. A real Paystack or Flutterwave test-mode account is free to open (verify) and is useful once, to capture real signed sample webhooks for the fixtures. |

**Cost recommendation:** Docker Compose remains the primary deliverable. **Verified from Render's own documentation (Dec 2026):** its free tier covers only static sites, web services, Postgres and Key Value (other service types, including background workers, are not free), free web services spin down after 15 minutes without inbound traffic, and free Postgres expires after 30 days, is limited to 1 GB and has no backups. So Render's free tier cannot run this design (a worker, a queue in the database, and a durable database). Other hosts are compared in ADR 0019. **Decided in T0b.13 (ADR 0019, 22 Dec 2026):** Compose plus a recording is the primary deliverable. A live demo, if wanted, is a paid VPS running the same Compose stack (first choice DigitalOcean Basic, 2 GiB), created when needed and destroyed afterwards, with a 48-hour rehearsal in T13.13. The host comparison and what was not verified are in the ADR.

**Surprise-bill guards:** no autoscaling, no usage-metered add-ons, a hard monthly spend alert on any paid host.

**Privacy:** synthetic data only.

---

## 5. Failure modes

| Failure | Expected behavior | Design response |
| --- | --- | --- |
| Duplicate webhook delivery | Processed once in effect | Unique dedupe key, `ON CONFLICT DO NOTHING`, return 200 |
| Webhook out of order | Same final state as in-order | Event log plus monotonic projection; park events awaiting a parent |
| Invalid webhook signature | Rejected, not stored | 401, structured log, rate limit |
| Body altered by a parser (signature mismatch) | Never happens silently | Scoped raw-body parser plus a regression test with a real signed sample |
| Provider never sends an event | Missing record surfaces | "Missing in provider" exception from reconciliation |
| API crashes after commit, before responding | Provider retries | Duplicate path handles it |
| **API down, worker up (new)** | Workers keep draining jobs; webhooks retry at the provider | Providers retry non-2xx; the simulator exercises this case |
| **Worker down, API up (new)** | Webhooks are accepted and queued; backlog visible | Transactional enqueue; job-age shown on the status page |
| **Frontend and API version skew (new)** | Clear failure, not corruption | `/api/v1` versioning, contract tests, response validation in development |
| Worker crashes mid-job | Job retried, no partial state | Short transactional handlers, idempotent effects, pg-boss expiry and retry |
| Job fails repeatedly | Visible, not lost | Retries with backoff, dead-letter queue, status UI, audited manual retry |
| Two workers pick the same candidate | One wins, other no-ops | `SKIP LOCKED`, locks, re-check, partial unique index |
| Two analysts act on the same exception | Second gets a clear conflict | Version column, `VERSION_CONFLICT` problem response |
| Import malformed or huge | Rejected or partially accepted with per-row errors | Multipart limits, streaming parse, per-row validation |
| Same file imported twice | No duplicate records | Natural-key dedupe plus file content hash |
| Database briefly unavailable | Requests fail, jobs resume | `/readyz`, retries, pg-boss reconnect behavior |
| Connection pool exhausted (API plus worker plus queue) | Degrade, don't deadlock | Explicit pool sizes, timeouts, a burst test in Spike 2 |
| Rate limiter state lost on API restart | Brief loosened limits | In-memory store accepted for a single instance; shared store needed before scaling out |
| **Settlement sync fails or provider API unavailable (new)** | Gap is visible, not silent | Scheduled retries with backoff, last-successful-sync shown in the UI, "expected settlement missing" exception after the provider's usual window |
| **Provider API credential invalid or rotated (new)** | Sync stops loudly | Health check on the credential, job failure surfaced in the job status UI, secret rotation procedure documented |
| **Provider amount units differ (kobo versus decimal naira) (new)** | Never mis-scaled | One parser per provider adapter with fixture tests; never assume units across endpoints |
| Amount rounding errors | Never | Integer minor units end to end |
| Simulator abuse in production | Not possible | Env flag, Admin-only, audited |

---

## 6. Security boundaries

**Trust boundaries**

1. Internet to webhook endpoint: no session, authenticated only by signature. Body hostile until verified.
2. Internet to proxy to API: authenticated users, role-checked.
3. **Next.js server to API (new):** the Next.js server is **not trusted to authorize**. It forwards the user's cookie, and the API decides. Next.js holds no database credentials.
4. Uploaded files: untrusted content, parsed defensively.
5. Browser to server: client never trusted.
6. API and worker to database: least privilege, ideally distinct DB roles (the API role cannot run migrations, and the audit table is insert and select only).

**Signature verification (verified against the official docs on 30 Nov 2026):**

*Paystack (re-verified against the current v2 documentation, 2 Dec 2026)*
- **Preferred: `Paystack-Signature`.** Format `t=<unix seconds>,v1=<kid>:<signature>`. The signature is a lower-case hex **HMAC-SHA512 over `t`, then a dot, then the raw request body**, keyed with the **whole webhook signing secret** (`whsec_` prefix included). Test and live mode have **separate signing secrets**, generated on the Dashboard under Developers > API configuration > Webhook signing secret. Verification steps from the docs: read the raw bytes before any JSON parsing, reject if `t` is more than **300 seconds** from server time, compare with a constant-time comparison against **every** `v1` entry, accept if any matches, ignore fields you do not recognise, return 401 on no match.
- **Rotation:** while a secret is being rotated (overlap of 1 hour, 24 hours, 3 days or 7 days) every webhook carries **two** `v1` signatures, one per secret. A leaked secret can be revoked and stops signing within a minute. So the server holds a **list** of signing secrets, not one.
- **A retried or resent webhook is signed again with a new `t`**, which is why the 300-second window does not reject legitimate retries, and why the signature can never serve as a dedupe key.
- **Fallback: `X-Paystack-Signature` (deprecated).** Hex HMAC-SHA512 of the raw body keyed with the secret key, no timestamp. It is still sent while the integration has a secret key. Accept it only when `Paystack-Signature` is absent. Docs warning: do not delete the secret key until your webhooks are confirmed to carry `Paystack-Signature` and your endpoint verifies it, or Paystack stops sending webhooks.
- **Raw bytes.** The current docs state plainly that re-serialising parsed JSON breaks the signature (spacing, numbers such as `1.50`, escaped characters) and show raw-body handlers. This matches our scoped raw-body parser. The construction was verified on real test-mode captures, including a rotation overlap (16 Dec 2026). Those bodies were already compact JSON, so no real Paystack body has yet shown the re-serialisation hazard; the rule stands.
- **Configuration:** `PAYSTACK_WEBHOOK_SIGNING_SECRETS` (comma-separated, for rotation) and `PAYSTACK_SECRET_KEY` (the fallback header, plus the Verify Transaction and Settlements API calls). Both are server-only secrets in the API and worker environments.
- **IP allowlist** (optional defense in depth): 52.31.139.75, 52.49.173.169, 52.214.14.220, the same for test and live. Only if the proxy passes the true client IP and you trust it. Never alone.
- **Webhook Events API:** Paystack logs every delivery and lets you list, fetch and **resend** events. A resend is **not idempotent**, so it produces a duplicate that our dedupe key must absorb. Useful for recovery after downtime and as the model for the simulator's redelivery scenario.

*Flutterwave v3 (legacy)*
- Header `verif-hash`: **the secret hash you configured, sent as a static string**. Setting a secret hash is optional in the v3 docs, but we require one. It does not sign the body. Compare with a constant-time comparison (the docs' sample uses `timingSafeEqual`), and treat the payload as unverified until confirmed through Flutterwave's transaction verification endpoint (status, amount, currency, `tx_ref`).
- Flutterwave says its source IP addresses are dynamic and recommends against strict IP allowlisting.

*Flutterwave v4*
- Header `flutterwave-signature`: a **Base64-encoded HMAC-SHA256 of the raw request body**, keyed with your secret hash. Setting a secret hash is required.
- The v4 payload includes `type`, `webhook_id`, a `timestamp` (milliseconds) and `data`. Because the timestamp is inside the signed body, an **event-age check is meaningful for v4**.
- **Documentation conflict, settled (16 Dec 2026):** the same v4 page also shows snippets that compare the header directly to the secret hash. A real capture matched the Base64 HMAC and nothing else. v4 deliveries come through Svix (`svix-id`, `svix-signature`, `svix-timestamp`), whose values have not been examined.
- Which version to model: build the second adapter against **v4** (so the HMAC path is exercised twice, once per provider) unless your real-world use case is v3. Both versions can sit behind the same adapter interface.

*Replay defense by provider*
- Paystack `Paystack-Signature`: signed timestamp with the documented 300-second tolerance, plus dedupe.
- Paystack `X-Paystack-Signature` (fallback) and Flutterwave v3: no signed timestamp, so use dedupe plus re-verification through the provider API for amounts that matter, plus a sanity check on event age where the payload has a time field.
- Flutterwave v4: dedupe plus a signed-timestamp window that tolerates a little future skew (one capture was 95 ms ahead of its arrival).

*Simulator*
- The simulator signs with its own configured secrets using the same algorithms (the `t.`-prefixed HMAC-SHA512 with `Paystack-Signature`, including a two-signature rotation case and a stale timestamp case, the legacy `X-Paystack-Signature`, static `verif-hash` for Flutterwave v3, HMAC-SHA256 base64 for v4), so the real verification code is exercised.

**Enforced on the server, never the client:** every role check, state transition, assignment rule, file limit, rate limit, and (post-MVP) maker-checker rule.

**Roles**

| Action | Viewer | Analyst | Admin |
| --- | --- | --- | --- |
| View transactions, matches, exceptions, audit | Yes | Yes | Yes |
| Import files, run matching | No | Yes | Yes |
| Assign, comment, resolve exceptions | No | Yes | Yes |
| Manual match, unreconcile | No | Yes | Yes |
| Manage users and config, use simulator, retry dead jobs | No | No | Yes |

**API hardening baseline:** `@fastify/helmet` headers, `@fastify/rate-limit` on login and webhook routes, strict body-size limits per route, no CORS needed under the single-origin design (leave it disabled rather than permissive), trust-proxy set to the proxy's ADDRESS and never to `true` or a hop count (Fastify 5.12.8 ignores a number; measured in Spike 3F), so client IPs and secure cookies behave behind Caddy, a central error handler that returns problem details without stack traces, OpenAPI docs disabled in production.

**Audit:** written in the same transaction as the action. Append-only enforced twice: the application DB role has INSERT and SELECT only, and a trigger rejects UPDATE and DELETE. Optional later: hash chaining.

**Secrets:** environment variables only. Webhook secrets, session secret and database URLs exist only in the API and worker. The web app receives none of them (no `NEXT_PUBLIC_` secrets). Different secrets per environment. `.env.example` committed, `.env` ignored.

**Other controls:** CSV-injection escaping on exports, Content-Security-Policy on the frontend, dependency audit in CI (not in T0.5; deferred to T13.14).

---

## 7. Project structure

```
/
  apps/
    web/                    Next.js (UI only)
      app/                  routes and layouts
      components/
      lib/api/              typed fetch client built on packages/contracts
    api/                    Fastify
      src/app.ts            app factory: registers plugins and routes, never listens
      src/server.ts         read env, listen, graceful shutdown
      src/config.ts         environment validation
      src/plugins/          auth, errors (problem+json), rate-limit, swagger, helmet
      src/routes/           one folder per feature: health, transactions, matches,
                            exceptions, imports, audit, admin, simulator
      src/webhooks/         per-provider plugin: raw parser, verify, ingest
      src/hooks/            request id, actor resolution
    worker/                 Node entry point
      src/handlers/         one file per job type
      src/index.ts          start pg-boss, register handlers, graceful shutdown
    simulator-cli/          CLI over packages/simulator
  packages/
    contracts/              Zod schemas: requests, responses, errors, job payloads
    domain/                 money, matching, settlement, state machines
    application/            use cases: imports, matching, exceptions,
                            webhooks, audit, authz
    db/                     prisma/, client.ts, repositories, locking.ts, queue.ts
    simulator/              scenarios, seeded generators, signers
  tools/
    lint/                   tests for the import boundary rules (a workspace package)
  spikes/                   spike code and RESULT.md files (kept as evidence)
  docs/                     REQUIREMENTS, ARCHITECTURE, DATA_MODEL, ADRs
  pnpm-workspace.yaml       workspaces and the shared tool-version catalog
  eslint.config.mjs         lint rules, including the boundary rules
  tsconfig.base.json        shared strict TypeScript settings
  docker-compose.yml        postgres, api, worker, web, proxy
  .env.example              dev-only placeholders; copy to .env (never commit .env)
  infra/postgres/           init/ (migration 0001, dev login roles) and verify/ (role checks)
  db-kit/                   the schema SQL and the 84 database checks (pnpm db:suite runs them)
  Caddyfile
  .github/workflows/        ci.yml: lint, typecheck, test, db-kit suite, Prisma drift check (the openapi-drift check is T13.14)
```

Where code belongs: anything that decides goes in `domain`; anything that orchestrates a transaction goes in `application`; anything that touches Postgres or the queue goes in `db`; anything that only translates HTTP, CLI or job input stays in `apps/*`; anything both sides of the HTTP boundary must agree on goes in `contracts`.

Record real decisions as ADRs in `docs/adr/` (for example "Why a standalone Fastify API", "Why one origin", "Why pg-boss", "Why a partial unique index").

---

## 8. Decisions I can postpone

- Final matching rule set and scoring weights.
- Rule-builder UI, multi-tenancy, multi-currency.
- Second provider adapter specifics (only the adapter interface is fixed).
- Maker-checker (reserve a `requires_approval` concept).
- Object storage for uploads (database storage for the MVP).
- Generated OpenAPI client (hand-written typed client first).
- Metrics, tracing, alerting.
- Hash-chained audit.
- Realtime updates (polling first).
- Shared rate-limit store (needed only when running several API instances).
- Whether settlement sync runs against real provider test-mode credentials or only against the simulator (the simulator path is required either way).

---

## 9. Architecture validation spikes (required)

All spikes live in `/spikes`, are time-boxed, and finish with a written `RESULT.md` plus an ADR. Treat pass criteria as hard gates.

### Spike 1: Concurrency control with Prisma and raw SQL

**Question:** Can the intended locking strategy guarantee that no record is ever in two active matches under contention, using Prisma 7 with raw SQL where needed?

**Time box:** 1 to 2 days.

**Setup:** Postgres in Docker. Minimal tables that copy the shape of DATA_MODEL.md section 4.7: `spike_record(id, amount_minor)`, `spike_match(id, leg)` and `spike_match_item(match_id, leg, source_record_id, allocated_minor, is_active)`, plus the partial unique index on `(source_record_id, leg)` for active items (plain SQL in `spikes/spike-1-concurrency/sql/schema.sql`). Records are immutable in the real schema, so they carry no `status` or `version`; T0b.8 adds a `version` column for strategy 2. Seed 1,000 records. A harness spawns N workers (2, 4, 8, 16) as separate processes, each repeatedly choosing random overlapping sets of 1 to 4 records and trying to match them. Attempts run in rounds, with the match tables reset between rounds, because every successful match uses its records up and a 1,000-record pool is spent after about 400 matches. After each round an audit query that does not rely on the index counts records in two active matches, so the strategy is also run with the index dropped. Two deliberately broken controls (unordered locks, no lock) show that the harness can see a deadlock and a double match.

**Strategies compared:**

1. `FOR UPDATE` in ascending id order plus re-check.
2. Optimistic: version column, retry on conflict.
3. `SERIALIZABLE` with retry on `40001`.
4. Partial unique index only, no locking (proves the index is a safety net). DATA_MODEL.md's test suite already shows 20 concurrent writers with no locking yield exactly one committed match on PostgreSQL 16; repeat it through Prisma.
5. `pg_advisory_xact_lock` keyed by record id (records are immutable, so row locks rewrite tuple headers for no benefit).

**Measure:** double-matched records (must be 0), deadlocks, retries per success, throughput, p95 latency, raw SQL needed inside Prisma interactive transactions.

**Also test:** interactive transaction timeout behavior; `FOR UPDATE SKIP LOCKED` through `$queryRaw` inside a transaction client.

**Pass criteria:** zero double matches over at least 10,000 attempts for each candidate strategy; deadlocks caught and retried, none unhandled; chosen strategy sustains the target rate without retry storms.

**Decision output:** primary strategy (expected: 1 plus the index). If Prisma is awkward under contention, move the matching write path to Kysely or raw `pg` inside `packages/db`.

**Result: passed (18 Dec 2026, ADR 0017, `spikes/spike-1-concurrency/RESULT.md`).** Strategy 1 plus the index, on PostgreSQL 17: no double match, retry or failure for it in any run, and 632 attempts/s with p99 73 ms at 16 workers. Strategy 5 is the fallback; 2 is correct but needs a column the design forbids; 3 lost 506 of 10,000 attempts at 5 retries; 4 left about 7,100 records doubled per run once the index was dropped. "The target rate" above never had a number, so the decision rule written in ADR 0017 before the run stands in for it. Also found: Prisma's `timeout` does not interrupt a lock wait, a `40001` at commit is a bare `DriverAdapterError`, and `SKIP LOCKED` works through `$queryRaw`. Not proven: the real schema (triggers, RLS, runtime roles), two legs under contention, and variance (one run per cell).

### Spike 2: Queue and transaction boundary (pg-boss versus outbox), from the API process

**Question:** From a separate Fastify API process and a separate worker process, can a job be enqueued atomically with the business write, retried safely after a crash and dead-lettered cleanly, using pg-boss with Prisma? Does it beat an outbox-plus-poller?

**Time box:** 1 to 2 days.

**Part A: pg-boss with the Prisma adapter** (API process enqueues, worker process consumes)

1. **Atomic enqueue (commit):** inside `prisma.$transaction`, insert a row and `boss.send(..., { db: fromPrisma(tx) })`. Job exists after commit.
2. **Atomic enqueue (rollback):** throw after `send`. Neither row nor job exists.
3. **Crash mid-job:** worker does a partial write, then `SIGKILL`. Job becomes available again after expiry, retry completes, effects applied once via an idempotency key.
4. **Failure and retry:** handler throws N times. Verify retry count, backoff intervals, dead-letter arrival and manual re-queue.
5. **Duplicate enqueue:** same business event twice. Verify singleton or dedupe keys, and that idempotent handlers cope when they fail.
6. **Transactional worker mode:** confirm that writes made with Prisma inside a `transactional: true` handler are **not** part of the job's transaction (only SQL run through the handler's `tx.executeSql` is). Record the result as the evidence for the decision to use ordinary workers with idempotent handlers. Also test a 1 s and a 30 s handler to document the long-transaction cost.
7. **Connections:** API in **send-only mode** (`supervise: false`, `schedule: false`, `migrate: false`), the worker in full mode, and pg-boss's own pool separate from Prisma's. Confirm whether the send-only instance still needs `start()`. Set pool sizes explicitly (a third-party summary reports a default pg-boss pool of 10, which is unverified) and confirm no exhaustion with the webhook route under a 200-request concurrent burst. Confirm the privileged-migration plan works: schema created by a privileged role, runtime roles lacking `CREATE` (T0b.11 found `pgcrypto` is not needed).
8. **Environment compatibility:** Prisma 7, `@prisma/adapter-pg` and the current pg-boss work together in the monorepo; record exact versions.
9. **Process separation:** stopping the worker leaves the API accepting and queueing; stopping the API leaves the worker draining.

**Part B: outbox comparison.** Implement the minimum outbox (business write plus `outbox` row in one transaction, a poller with `FOR UPDATE SKIP LOCKED`, relay to `boss.send` or direct handling). Run scenarios 2 to 4. Record lines of code and failure modes left to you.

**Pass criteria (pg-boss path):** scenario 2 shows no orphans; scenario 3 shows no lost job and no duplicated effect; scenario 4 shows configured retry, backoff and dead-lettering; scenario 7 shows no connection exhaustion; scenario 9 shows independent operation.

**Decision output:** pg-boss with transactional enqueue if all pass; otherwise outbox plus pg-boss relay. ADR with measurements.

**Result: passed (21 Dec 2026, ADR 0018, `spikes/spike-2-queue/RESULT.md`).** Scenarios 1 to 9 pass and part B is built. Pinned: `pg-boss` 12.40.1 with Prisma 7.10.1. Decision: pg-boss with transactional enqueue; the outbox plus relay is the tested fallback. Section 3.7 has the findings.

### Spike 3 (new): Fastify API, raw-body webhooks and cross-process auth

**Question:** Does the standalone Fastify design work end to end for the three riskiest HTTP concerns: exact-byte webhook signatures, cookie sessions across proxy, Next.js and API, and schema-driven contracts?

**Time box:** 1 to 1.5 days (scenario 10 depends on account setup).

**Scenarios:**

1. **Raw-body HMAC:** a Fastify plugin with a scoped `Buffer` content-type parser verifies a Paystack-style HMAC-SHA512 signature over a real sample payload. Confirm: valid signature passes; one changed byte fails; a re-serialized body (different whitespace or key order) is detected as a mismatch if hashed wrongly; other routes still parse JSON normally; oversize bodies are rejected.
2. **Duplicate and replay:** send the same signed body twice. The second returns 200 and creates no second event (use a stub store, the real one comes with Spike 2).
3. **Better Auth integration:** mount Better Auth in Fastify using its documented catch-all handler pattern with `@better-auth/prisma-adapter` on Prisma 7 (pinned, with an explicit output path). Sign in, receive an `HttpOnly` `SameSite=Lax` cookie, and call a protected route through `auth.api.getSession`. Confirm logout invalidates the session server-side, the request body reaches `auth.handler` intact after Fastify's JSON parsing, roles can be stored and enforced (additional user field versus the admin or access-control plugin), the base path can sit under the chosen prefix, and rate limiting works. Record exact versions.
4. **Single origin:** run Caddy (or a Next.js rewrite) so the browser sees one origin. Confirm no CORS is needed and the cookie is first-party.
5. **Next.js server component to API:** a server component forwards the `cookie` header to `/api/v1/me` and renders the user. Confirm an anonymous request is rejected by the API, not just redirected by Next.js.
6. **Contract:** one route with Zod request and response schemas from `packages/contracts`. Confirm validation errors return problem details with a stable `code`, response serialization strips unknown fields, and the generated OpenAPI matches. Record the Fastify, type-provider and Zod versions that work together.
7. **Uploads:** `@fastify/multipart` with file-size and file-count limits; confirm oversize uploads are rejected before being buffered fully.
8. **Tests:** the same flows covered with Fastify `inject()`, with no network.
9. **Rate limiting and trust proxy:** login rate limit keyed by client IP works behind Caddy, and `Secure` cookies are issued correctly behind TLS termination.
10. **Real signature fixtures (new):** open free test-mode accounts with Paystack and Flutterwave, capture at least one real signed webhook from each (Paystack `charge.success` with a generated test signing secret so it carries `Paystack-Signature`, Flutterwave v4 `charge.completed`, and a v3 one if you will support v3), and store them as fixtures. Verify them with the production verification code. This settles the open questions: that the Paystack `t.` plus raw-body construction and the 300-second window work on a real capture (including a rotation overlap with two `v1` entries), the Flutterwave v4 HMAC-versus-static-header documentation conflict, and each provider's real dedupe identifiers.

**Pass criteria:** all ten scenarios pass with recorded versions; auth requires no tokens in browser storage; no route accepts a request that the API's policy would deny.

**Decision output:** confirm Fastify and the auth library, or select the fallback (different auth library, or NestJS if the plugin model proves too costly).

**Result: passed (16 Dec 2026, ADR 0016, `spikes/spike-3-fastify/RESULT.md`).** Scenarios 1 to 8 passed between 11 and 15 Dec; 9 and 10 on 16 Dec. Fastify and Better Auth are confirmed.

- **Login limit and cookies (9):** a numeric `trustProxy` does nothing in Fastify 5.12.8. Caddy replaces the `X-Forwarded-*` headers of a client it does not trust, and the limit holds with the proxy named. A `Secure` cookie gets the `__Secure-` prefix, decided by the base URL alone.
- **Real fixtures (10):** the Paystack construction and the Flutterwave v4 HMAC hold on real captures. Both test payments were NGN 1,000: Paystack sent `100000` (kobo) and Flutterwave v4 sent `1000` (naira). v3 `verif-hash` is a static copy of the secret hash.
- **Not proven:** the address of a client on the internet behind the hosted proxy (T13.13); a Paystack retry after a failure or any Flutterwave resend (T8.2).

### What the spikes change

| Outcome | Architecture change | What happened |
| --- | --- | --- |
| Spike 1 passes with locking plus index | Section 3.8 stands | **Yes.** Section 3.8 stands |
| Spike 1 shows Prisma friction | Matching write path moves to Kysely or raw `pg` in `packages/db` | No |
| Spike 1 shows lock contention | Evaluate `SERIALIZABLE` with retry, or partition matching runs by scope | No |
| Spike 2 passes | Section 3.7 stands | **Yes.** Section 3.7 stands |
| Spike 2 adapter failure | Outbox plus relay becomes the enqueue path; handlers stay idempotent | No |
| Spike 3 passes | Sections 3.2, 3.3 and 3.4 stand | **Yes.** Sections 3.2 to 3.4 stand |
| Spike 3 auth friction | Swap auth library, or implement sessions on audited primitives; the single-origin design stays | No |
| Spike 3 Fastify friction beyond a day | Reconsider NestJS or Express with explicit validation | No |
| Any spike exposes a hosting or pooling constraint | Revisit sections 3.6 and 4 | No change forced. Hosting is ADR 0019 |

---

## 10. Verification log (official sources, 30 Nov 2026; spike results to 22 Dec 2026)

Status key: **Verified** = read in the official documentation or the project's own README, or shown by a test or capture where the row says so. **Partial** = official source says part of it. **Unverified** = not confirmed from an official source; must be checked at the stated point.

| Item | Status | What the source says | Remaining action |
| --- | --- | --- | --- |
| Paystack webhook signature (current) | Verified (16 Dec 2026, real capture) | `Paystack-Signature: t=<unix s>,v1=<kid>:<hex>`, kid `whk_...`; HMAC-SHA512 over `t.` plus the raw body, keyed with the whole `whsec_` secret; 300-second tolerance (`t` was the arrival second); two `v1` entries during rotation, either secret enough | None. T8.2 builds the production verifier |
| Paystack legacy signature | Verified (deprecated) | `X-Paystack-Signature`: HMAC-SHA512 of the raw body keyed with the secret key, no timestamp, sent while a secret key exists | Fallback only. Still sent on real captures (16 Dec 2026); whether it verified was not reported (T8.2) |
| Paystack retries, timeout and IPs | Verified | Live: every 3 minutes for 4 tries, then hourly up to 72 hours. Test: hourly for 10 hours. 30-second timeout per attempt. Three source IPs, same for test and live | None |
| Paystack webhook events API | Verified | List, fetch and resend delivered events. Resend is not idempotent | Use for recovery and to model the simulator's redelivery |
| Paystack local testing | Verified | Tunnel (ngrok or cloudflared). The test webhook URL is saved under Developers > API configuration and is separate from the live URL | Week-1 setup |
| Paystack event identifiers | Partial | No unique delivery id documented. Real `charge.success`: `data.id` (number), `data.reference`. One resend had identical bytes and a new signature (16 Dec 2026) | Dedupe key stays a placeholder until a failure retry is seen (T8.2) |
| Paystack amount units | Verified (16 Dec 2026, real capture) | `data.amount` is an integer in kobo: a NGN 1,000 test payment arrived as `100000` | T3.4 applies it. Check other endpoints separately |
| Paystack has no settlement webhook | Verified (by absence) | Documented events include charge, refund, transfer, dispute; none for settlement | None |
| Paystack Settlements API | Verified | `GET /settlement` and a settlement's transactions (`/settlement/:id/transactions`, or `/transaction?settlement=`); fields include total processed, fees, effective amount, deductions, settlement date, status (success, processing, pending, failed) | Confirm this endpoint's amount units in sandbox (T9.1) |
| Flutterwave v3 `verif-hash` | Verified (16 Dec 2026, real capture) | Static copy of the secret hash; optional; does not sign the body | Re-verify via transaction verify endpoint |
| Flutterwave v4 `flutterwave-signature` | Verified (16 Dec 2026, real capture) | Base64 HMAC-SHA256 of the raw body, keyed with the secret hash. Payload has `webhook_id`, `type`, `timestamp` (ms), `data.id`; delivered through Svix | Choose the dedupe key after a second v4 event; examine the `svix-*` headers (T8.2) |
| Flutterwave amount units | Verified for v4 charge (16 Dec 2026, real capture) | A NGN 1,000 test payment arrived as `data.amount` `1000`: naira, not kobo | Each adapter converts to minor units. Confirm v3 and settlements when built |
| Flutterwave retries and timeout | Verified | 3 retries, 30 minutes apart; 60 second timeout; dynamic IPs, so avoid IP allowlisting | None |
| Flutterwave Settlements API | Verified | v3 `GET /v3/settlements` and `/v3/settlements/{id}`: gross, app_fee, merchant_fee, chargeback, refund, stampduty_charge, net_amount, transaction_count, status, due and processed dates, included transactions; v4 has a settlement resource; amounts are decimal | Confirm v4 field names when modeling v4 (T9.1) |
| pg-boss version and requirements | Verified (T0b.9) | Docs site showed 12.40.0; Node 22.12 or newer; PostgreSQL 13 or newer. Installed and exercised at 12.40.1 | Pinned at 12.40.1 in the pnpm catalog (T0b.9) |
| pg-boss Prisma adapter | Verified (T0b.9) | Requires Prisma 7 or newer with `@prisma/adapter-pg`; per-call `db: fromPrisma(tx)`; rollback rolls the job back; not usable as constructor `db` with default `migrate` or `supervise`. Exercised in T0b.9 with Prisma 7.10.1 and pg-boss 12.40.1: commit leaves the row and the job, rollback after `send` leaves neither, a failed `send` rolls the row back, and a `send` without `db` leaves an orphan job. The adapter runs pg-boss's SQL on the transaction's own connection | None (T0b.11 and T0b.12 done). The constructor-level `db` claim was not exercised; the design does not use it |
| pg-boss queues must exist before `send` | Verified (T0b.9) | A `send` to a queue that was never created throws `Queue <name> does not exist`; `start()` does not create queues | Settled in T0b.11: an owner-run migration creates the queues; the API and worker roles are refused `createQueue` |
| pg-boss crash recovery | Verified (T0b.10) | A worker killed with SIGKILL leaves its job `active` until `expireInSeconds` passes and the supervisor runs; the job then returns to `retry` and a healthy worker completes it with `retryCount` 1. 2.0 to 3.0 s with `expireInSeconds` 2 and a 1 s supervisor. The supervisor interval defaults to 60 s (read in the source) | Set `expireInSeconds` and the supervisor interval in T3.6. Recovery at the default interval and `heartbeatSeconds` (minimum 10 s) were not tested |
| pg-boss retry, backoff and dead letter | Verified (T0b.10) | `retryLimit` 2 gives 3 attempts. With `retryDelay` 1 and backoff the gaps were 1.5 to 2.05 s, then 2.5 to 4.05 s, inside the documented window plus polling. After the last failure the original is `failed` and one copy waits in the dead-letter queue with `sourceName`, `sourceId`, `sourceRetryCount` and `sourceOutput` | None |
| pg-boss manual requeue | Verified (T0b.10) | `boss.retry()` on the failed original leaves the dead-letter copy `created`, so the event has two live jobs. Sending a new job and cancelling the copy in one `fromPrisma(tx)` transaction requeues once, refuses a second requeue and survives two concurrent requeues | T11 uses this pattern for the audited retry |
| pg-boss duplicate enqueue | Verified (T0b.10) | A deduped `send` returns `null`. `singletonKey` alone does not dedupe on a standard queue. With `singletonSeconds` it dedupes within a fixed slot aligned to the epoch (two sends either side of a boundary both succeed). Policies `short`, `stately` and `exclusive` refuse a second job with the same key while one is waiting | Treat queue dedupe as best effort. Keep the unique business key and the idempotent handler |
| pg-boss send-only flags | Verified (T0b.11) | `supervise`, `schedule`, `migrate` default true and can be set false. A send-only instance still needs `start()`: `send` throws `Database not opened` without it, even with `db: fromPrisma(tx)`. The API role needs `DELETE` on `pgboss.instance`, because `start()` registers and trims instances | None |
| pg-boss transactional worker | Verified (T0b.11) | Handler gets pg-boss's transaction; not a Prisma transaction. A Prisma write in the handler commits at once and survives the job's failure; a `tx.executeSql` write rolls back with it. A 30 s handler held one open transaction for 29.9 s with no timeout | Use ordinary workers with idempotent handlers |
| pg-boss privileges | Verified (T0b.11, PostgreSQL 16 and 17.12) | Needs neither `pgcrypto` nor `CREATE` on the database. The schema is created by infrastructure for `recon_owner`, pg-boss installs as the owner with `createSchema: false`, and runtime roles get data privileges only. The API needs `SELECT` on `version` and `queue`, `SELECT` and `INSERT` on `job` and `job_common`, and full DML on `instance`. The worker also needs `UPDATE` on `queue` and `version` and DML on `job_dependency` | Confirmed on 17.12. Write the grants into the real migration (T3.6) |
| pg-boss queue statistics | Verified (T0b.11) | `getQueueStats` serves a cache and, when it is stale, re-counts and writes it, so the API role is refused only when the cache is stale. Exact counts by state come from `SELECT ... GROUP BY state` on `pgboss.job` | `/ops/jobs/summary` uses the SQL read |
| pg-boss job states | Verified (T0b.11) | `created`, `retry`, `active`, `completed`, `cancelled`, `failed`: the same six in the types and the database enum. Dead letter is a queue | None |
| pg-boss burst and process separation | Verified (T0b.11) | 200 simultaneous requests, Prisma pool 5 and pg-boss pool 2: all accepted, peaks 5 and 1 connections. A pool of 1 fails with clean 503s and keeps orders and jobs matching. A stopped worker leaves the API accepting; a restarted worker drains with the API gone | Size pools at build time (T3.6, section 3.6) |
| pg-boss default pool size | Verified (source, T0b.11) | The pool defaults to 10 (`pg`'s default, which pg-boss reports as `max ?? 10`) | Set explicitly (2 for the API, 4 for the worker in the spike; T3.6) |
| Prisma 7 transactions | Verified (T0b.8) | `maxWait` default 2000 ms, `timeout` default 5000 ms, `Serializable` supported on PostgreSQL. `timeout` does not interrupt a statement waiting for a lock (use `lock_timeout`, error `55P03`). A conflict is `P2034` at a statement and a bare `DriverAdapterError` with `cause.originalCode` `40001` at commit. A transaction past its `timeout` is rolled back whole (`P2028`). `FOR UPDATE SKIP LOCKED` works through `$queryRaw` | None; see ADR 0017 |
| Prisma versions | Verified (via Better Auth docs) | Prisma 8 not supported by Better Auth's adapter; npm tags resolve to a Prisma 8 RC; install Prisma 7 explicitly | Pinned exact 7.10.1 (ADR 0003) |
| Better Auth with Fastify | Verified (12 Dec 2026, tests) | Catch-all handler and `auth.api.getSession` with `fromNodeHeaders`; ESM required. Pinned 1.7.30 | None; see ADR 0016, 3B |
| Better Auth with Prisma | Verified (12 Dec 2026, tests) | `@better-auth/prisma-adapter` 1.7.30 with Prisma 7 and `@prisma/adapter-pg`; the `auth` package generates the schema, not the migration | None. The faults found are in the spike's RESULT.md, 3B |
| Better Auth roles, base path, rate limits | Verified (12 Dec 2026, tests) | Additional user fields; base path can move but stays; `@fastify/rate-limit` on the catch-all | Limit figures in T1.4 |
| Fastify 5 | Verified | Requires Node 20 or newer; stricter JSON Schema requirements; split type-provider validator and serializer types | Pinned exact 5.12.8 (T0.6, ADR 0006) |
| `zod` | Verified (6 Dec 2026, tests) | 4.6.7: `z.uuid()` enforces RFC version bits and rejects some ids Postgres accepts (use `z.guid()`); a refinement still runs after a failed pattern; schemas with pipes and transforms convert to JSON Schema, keeping a string's pattern for input but not for output | Pinned exact 4.6.7 (ADR 0007) |
| Prisma 7.10.1 raw queries and the `PrismaPg` adapter | Verified (6 Dec 2026, real Postgres 16 and the generated client) | `$queryRaw` returns `int8` as `bigint`; a tagged template binds every value as a parameter; a transaction client can run the same repository function; `timestamptz` would arrive as a millisecond `Date`, so the repository formats it in SQL | Used in `packages/db/src/records.ts` (ADR 0008) |
| `fastify-type-provider-zod` | Verified (15 Dec 2026, tests) | 7.0.0 works with Fastify 5.12.8, Zod 4.6.7 and `@fastify/swagger` 9.9.5 | Pinned (ADR 0016, 3E). `apps/api` moved in T0b.15 |
| `@fastify/helmet` | Verified (6 Dec 2026, npm registry and tests) | 13.2.0 works with Fastify 5.12.8: its headers are on 404 and 500 problem responses too. 13.2.1 was two days old and skipped | Pinned exact 13.2.0 (ADR 0006) |
| `@fastify/rate-limit`, `multipart`, `swagger` | Verified (12 to 15 Dec 2026, tests) | 11.3.0, 10.1.9 and 9.9.5. `bodyLimit` does not apply to multipart routes; stop early on busboy's `limit` event | Pinned. `@fastify/cors` is not used (single origin) |
| Single origin and Next forwarding | Verified (13 Dec 2026, tests and browser) | One origin through Caddy, no CORS, host-only cookie; a server component forwards the cookie and the API rejects anonymous calls | None |
| Better Auth Origin check | Partial | Sign-in works through a real server; why `inject()` behaves differently is unknown | Test auth flows through a real server too (T1.4) |
| Proxy trust and `Secure` cookies | Verified (16 Dec 2026, live behind Caddy) | A hop count is ignored; name the proxy's address. `Secure` follows the base URL and adds the `__Secure-` prefix | Internet client address behind the hosted proxy (T13.13) |
| Fastify 5.12.8 request ids, validation and parsing | Verified (6 Dec 2026, `inject()` tests) | `requestIdLogLabel` as a top-level option is deprecated (use `logController`); the default `genReqId` trusts the inbound header; the built-in Ajv coerces types (a number passes for a string field) and stops at the first error; the default parser also accepts `text/plain` | Handled in T0.6 (ADR 0006). Both solved by the Zod type provider (T0b.5), which `apps/api` uses since T0b.15 |
| Node.js | Verified | Node 26 Active LTS since 28 Oct 2026; 24 Maintenance LTS to 30 Apr 2028; 22 to 30 Apr 2027; 20 end of life | Node 24 is what CI runs. The Node 26 job is deferred to T13.14 |
| TypeScript 7 with typescript-eslint | Verified (3 Dec 2026, npm registry) | npm `latest` is TypeScript 7.0.2; typescript-eslint 8.74.0 declares support for TypeScript `>=4.8.4 <6.1.0` | Pinned TypeScript 6.0.3 (ADR 0001). Re-check when typescript-eslint supports 7 |
| Prisma 7.10.1 set and its install behaviour | Verified (4 Dec 2026, npm registry and a working install) | `prisma` latest tag is 8.0.0-rc.39; `@prisma/client` and `@prisma/adapter-pg` latest are 7.10.1 and the client's peer on `prisma` is `*`. An empty schema validates and generates, the generated client typechecks under NodeNext and TypeScript 6.0.3, and connects as `recon_api_login` through `@prisma/adapter-pg`. pnpm 12 needs an allow or deny decision for the install scripts of `prisma`, `@prisma/engines` and `esbuild` | Pinned exact 7.10.1 (ADR 0003). `prisma migrate` and `db pull` against these roles were verified in T0.4 (next row) |
| Prisma 7.10.1 with the custom SQL | Verified (4 to 5 Dec 2026, PostgreSQL 17) | `migrate deploy` applies all 13 migrations and the 84 checks pass. `db pull` writes partial indexes as `where: raw(...)` under the `partialIndexes` preview feature, generated columns as `dbgenerated` defaults and identity columns as `autoincrement()`. `migrate diff` sees columns, indexes, partial indexes and generated expressions, not CHECKs, triggers, policies or RLS | Pinned. CI runs both the 84 checks and `migrate diff --exit-code` (`docs/prisma-drift.md`). Also measured: Prisma sees no grants, and does not notice an edited applied migration (our tests do); `migrate dev` stops with P3014 because the owner login cannot create a shadow database |
| PostgreSQL major version | Verified (Spikes 1 and 2) | Compose PostgreSQL 17.12 | Pinned `postgres:17.12` (T0b.14) |
| Render free tier | Verified | Only static sites, web services, Postgres and Key Value are free. Free web services spin down after 15 minutes idle. Free Postgres expires after 30 days, 1 GB, no backups, no managed pooling. Workers are not free | None. Ruled out for this design |
| Other free tiers (Fly.io, Railway, Oracle) | Verified (22 Dec 2026) | Read for the hosting decision; see ADR 0019 | None |
| VPS pricing | Verified (22 Dec 2026) | DigitalOcean Basic 2 GiB $12 a month before tax; see ADR 0019 | Recheck before paying (T13.13) |
| Provider fee schedules for the simulator | Unverified | The Paystack and Flutterwave settlement samples show fee and net fields, not the schedule | Link the provider's own pricing page in the repo when modeling fees (T10.1); keep fees as configuration |
