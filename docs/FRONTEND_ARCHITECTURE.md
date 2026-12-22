# FRONTEND_ARCHITECTURE.md: Parity web app

Status: Draft v1 (Prompt 4, step 5). Inputs: DESIGN.md, BACKEND_CONTRACT.md, ARCHITECTURE.md v2.1. Save this alongside ARCHITECTURE.md (or merge it into section 3 there).

The frontend is a Next.js app that contains **no business rules and no database access**. It renders what the Fastify API returns, sends the user's actions back, and reflects the API's decisions. Everything below follows from that.

---

## 1. Summary of decisions

| Area | Decision |
| --- | --- |
| Framework | Next.js 16 (App Router) with React 19, TypeScript strict. Node 24 baseline (ARCHITECTURE.md 3.1) |
| Rendering model | **Server-first reads, client islands for live data and mutations** |
| Server data | Server Components call the API over the internal network, forwarding the user's cookie |
| Client data | TanStack Query v5, only inside islands (health strip, import progress, ops, simulator, palette search, mutations) |
| Mutations | Client islands call the API directly. **No Server Actions.** After success: invalidate island queries and `router.refresh()` |
| Forms | React Hook Form with the Zod resolver, using the shared schemas from `packages/contracts` |
| Styling | Tailwind v4, tokens as CSS variables (DESIGN.md section 1) |
| Primitives | Base UI (headless) for dialog, popover, menu, select, tooltip. No pre-styled component library |
| Icons | Phosphor through one `<Icon>` wrapper |
| Charts | None. Rulers and trails are small custom SVG and CSS components |
| Tables | Semantic HTML. No table library, no virtualization (keyset pagination keeps pages small) |
| Motion | CSS only |
| State | URL for filters and cursors, TanStack Query for server state in islands, `useState` locally, cookies for theme and density |
| Testing | Vitest and Testing Library for components, Playwright (with axe) for end-to-end |
| Mock mode | A typed API adapter with an in-repo mock implementation, switchable by environment variable and a `?scenario=` parameter |

---

## 2. Verified and unverified facts

| Item | Status | Detail |
| --- | --- | --- |
| Next.js current line | Verified | Next.js 16 is the current LTS line. nextjs.org lists 16.4 (published 2026-10-06). A third-party tracker reports 16.4.6 in Nov 2026. T0.9 pins 16.4.6; 16.5.0 (2 Dec 2026) was too new for the supply-chain release-age guard (ADR 0001) |
| Next.js Node minimum | Partial | The installation docs list Node 20.9 as the minimum. We run Node 24 regardless |
| TanStack Query with the App Router | Verified | Next's own guide: prefetch in a Server Component, dehydrate into `HydrationBoundary`, create a new `QueryClient` per server render and reuse one in the browser. The TanStack docs warn **against using Server Actions as a `queryFn`**, because client-invoked actions run serially |
| Tailwind v4 | Verified | Configuration lives in CSS (`@theme`), no `tailwind.config.js`. Attribute-driven dark mode uses `@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *))`. Pitfall noted in DESIGN.md 1.5 |
| Base UI | Verified (sources vary on dates) | Stable v1 with about 35 components; package renamed to `@base-ui/react`. Radix is still maintained; sources disagree on how actively. We choose Base UI for its unstyled, data-attribute-friendly API |
| Phosphor in React | Verified | Six weights, `IconBase` for custom icons, a separate `ssr` import path for Server Components that cannot use `IconContext`, and `optimizePackageImports` for bundle size |
| ₦ in the chosen fonts | Verified by test | Present in Fraunces, Source Sans 3 and Source Code Pro **only in `latin-ext`** (DESIGN.md 1.3) |
| Zod 4 with React Hook Form resolvers | **Unverified** | Confirm the installed `@hookform/resolvers` supports the Zod major used by `packages/contracts` |
| Next.js `proxy` (formerly `middleware`) file name and behaviour in 16 | **Partly verified** | The file is `proxy.ts`. T0.14 uses it to carry the mock scenario header, and a temporary app on 16.4.6 loaded it in `next dev` and `next build` (listed as "Proxy (Middleware)"). Its use for sign-in redirects, with cookies, is still unverified (slice S1) |
| Rewrites with large multipart uploads in dev | **Unverified** | Next's rewrite proxy may cap request body size. Test a large CSV through it in slice S3, and use Caddy in dev as well if it does |
| Strict CSP with Next's inline bootstrap scripts | **Unverified** | Needs a nonce strategy. Settle in slice S1 |
| `cookies()` and `headers()` being async in the installed version | Verified | Both return a promise in 16.4.6. `await cookies()` is used by the root layout (T0.9) and `await headers()` by the server API client (T0.11, ADR 0011) |

---

## 3. Rendering model: server-first, client islands

**Decision.** Pages are Server Components. They fetch from the API on the server (cookie forwarded), render the list or detail, and ship almost no JavaScript for read-only content. Interactivity lives in small **client islands**.

**Why this fits Parity.**

- Filters, tabs, sort and cursors are all in the URL, so a list is a server-rendered page of links and plain GET forms. No client state, no hydration cost, fully accessible and shareable.
- Most of the product is reading and then taking one decisive action. The actions are islands.
- It keeps JavaScript small, which matters for the "feels professionally designed within five seconds" goal.

**Alternatives considered.**

1. *Client-side everywhere with TanStack Query.* Flexible, but ships far more JavaScript, adds loading states to every page, and re-implements what the server already does well.
2. *Server Actions for mutations.* Rejected in ARCHITECTURE.md: every mutation must go through the API so there is one place for authorization, validation and audit, and so the simulator, tests and CLI use the same path. TanStack's docs also advise against Server Actions as query functions.

**Change my mind if** the number of islands grows past about six and they start sharing client state. Then move the shared state into TanStack Query across those screens.

### 3.1 Boundary table

| Screen | Server components | Client islands |
| --- | --- | --- |
| Shell | Section tabs, page frame, account menu shell | Health strip (polls), theme toggle, command palette, offline strip, receipt strip host |
| Sign in | Page frame | Sign-in form, login vignette (CSS animation) |
| Today | Rulers, chase list, headline | `AutoRefresh` (calls `router.refresh()` every 30s while visible and on focus) |
| Records | List, filter form (GET), pagination links | Density toggle, debounced search box (updates the URL) |
| Record detail | Facts, matches, history | Void action (consequence sheet) |
| Matches and match detail | Lists and statements | Reverse action (consequence sheet with dry run) |
| Exceptions | Queue, view tabs, trail rows | Quick-assign menu |
| **Exception detail** | Header, money trail, evidence, timeline | Assign menu, status control, comment form, resolve sheet, **manual match builder** (selection and running totals), conflict banner |
| Imports | History list | Upload wizard (multi-step), progress island (polls) |
| Events | List, detail | Reprocess action |
| Ops | Page frame | Polling panels |
| Audit | List with server-side filters | None |
| Simulator | Page frame | Scenario runner, fault controls, run poller |
| Admin | Lists | Create and edit forms |

### 3.2 Streaming and partial failure

Each independent panel is its own async Server Component inside `<Suspense>` with a skeleton, so panels load in parallel. A panel catches its own fetch error and returns the **error state component** (DESIGN.md section 5), so one failing panel never takes down the page (the "partial" state). `error.tsx` per route segment handles whole-page failures. Add `loading.tsx` for first paint.

---

## 4. Data fetching

### 4.1 One typed client, two fetchers

`packages/contracts` defines every request and response schema. `apps/web/lib/api` builds a typed client from a **fetcher**:

```ts
// lib/api/create-api.ts (shape, not final code)
export function createApi(fetcher: Fetcher) {
  return {
    records: { list: (q: RecordsQuery) => fetcher("/records", { query: q, schema: RecordsPage }), /* … */ },
    exceptions: { get: (id: string) => fetcher(`/exceptions/${id}`, { schema: ExceptionDetail }), /* … */ },
    // one method per endpoint in BACKEND_CONTRACT.md
  };
}

// lib/api/server.ts: runs only on the server
import { headers } from "next/headers";
export async function serverApi() {
  const incoming = await headers();
  const cookie = incoming.get("cookie"); // raw: cookies().toString() re-encodes values
  const correlationId = /* the incoming x-correlation-id if well formed, else */ crypto.randomUUID();
  return createApi(makeFetcher({
    baseUrl: apiBaseUrl(process.env.API_INTERNAL_URL, process.env.NODE_ENV), // origin + /api/v1
    headers: { "x-correlation-id": correlationId, ...(cookie && { cookie }) },
  }));
}

// lib/api/browser.ts: relative URLs on the single origin, cookie sent by the browser
export const browserApi = createApi(makeFetcher({ baseUrl: "/api/v1", credentials: "same-origin" }));
```

- **Responses are validated against the Zod schema in development and tests**, and not in production, so contract drift fails loudly before it ships. The body is returned as received either way, so response schemas must not transform values.
- `makeFetcher` throws an `ApiError` for every failure, with `kind`, `code`, `status`, `correlationId`, `errors[]` and `current`. `kind` is `problem` (a problem+json body, `code` set), `http` (an error status without a usable problem body), `network`, `timeout` or `invalid_response`. The UI branches on `kind`, then `code`.
- Requests time out after 10 seconds. A caller's own abort is rethrown unchanged.
- A client has one method per endpoint that exists in the API. So far: `records.list`.
- `serverApi()` returns the mock implementation instead when `API_MODE=mock` (11.1). Nothing that calls it can tell the difference.
- Server fetches are uncached and depend on the cookie, so these pages render dynamically. `API_INTERNAL_URL` is server-only configuration: an origin such as `http://127.0.0.1:4000`, which is the default in development and tests and is required otherwise. It is not a secret, but never expose it.

### 4.2 Client islands and TanStack Query

- A single `QueryClientProvider` in a client `Providers` component, with one `QueryClient` per server render and one reused in the browser (the documented pattern).
- Queries use `useQuery` (not `useSuspenseQuery`) because panels need their own local error and loading states. Query keys come from per-feature `queryOptions` factories that take the fetcher as an argument.
- Polling intervals come from BACKEND_CONTRACT.md section 6. Polling stops on terminal states (for example a finished import) and when the tab is hidden.
- **Mutations:** `useMutation` calling `browserApi`, with an `Idempotency-Key` generated once per sheet open. On success: show a receipt strip, invalidate island queries, and call `router.refresh()` so Server Components re-fetch. On `VERSION_CONFLICT`: show the conflict banner and keep the user's text. On `RECORD_ALREADY_MATCHED`: highlight the records and keep the sheet open.
- No optimistic updates in the MVP. Money decisions should show the server's answer, not a guess.

### 4.3 Caching and freshness

Server fetches are not cached across requests. Freshness comes from `AutoRefresh` islands, window-focus refetch and post-mutation refresh, not from background caches. This is deliberate: stale reconciliation data is worse than a slightly slower page.

---

## 5. Forms and validation

**Decision.** React Hook Form with the Zod resolver, using schemas from `packages/contracts`. The same schema validates in the browser, in Fastify and in tests.

- Forms in scope: sign-in, import wizard (column mapping, account choice), manual match builder (selection plus reason), resolve and reverse sheets (reason, resolution type), assign, comment, admin user and account forms.
- Server errors map back onto fields through `errors[].path`. A summary at the top moves focus on failed submit.
- Labels are always visible. The reason field is the "signed note" component.
- **Alternatives:** native forms plus a hand-written helper (fewer dependencies, more code and more bugs); TanStack Form. React Hook Form's uncontrolled approach re-renders less and is widely used in teams.
- **Change my mind if** the resolver does not support the Zod version in `packages/contracts` (unverified, section 2). Then validate with `schema.safeParse` in a small custom hook.

---

## 6. Components and libraries

| Concern | Choice | Alternatives and why not |
| --- | --- | --- |
| Primitives | **Base UI** | *shadcn/ui*: the most recognisable "default look", against the brief. *Radix*: fine and maintained, but Base UI is where new work is reported. *React Aria Components*: strongest accessibility and date components, but a heavier mental model. Fall back to it if a date-range picker or combobox is needed |
| Icons | **Phosphor** via `<Icon>` | Lucide and others: decided against |
| Variants and classes | `clsx` plus small helper functions | `class-variance-authority` and `tailwind-merge`: skip unless variant logic gets repetitive |
| Dates and numbers | `Intl` only | `date-fns` or `dayjs`: unnecessary, the formats are fixed (DESIGN.md 4.1 and 4.2) |
| Money | `BigInt` plus a formatter | Floats: never |
| Command palette | Base UI dialog plus simple matching | `cmdk`: an extra dependency for little gain |
| Keyboard shortcuts | A 40-line custom hook | `tinykeys` and similar: not needed for a handful of shortcuts |
| Charts | Custom SVG | Chart libraries: pie and donut are banned and rulers are bespoke |
| Tables | Semantic HTML | `TanStack Table` and virtualization: the server paginates by keyset, pages are 50 rows |

**Budget and bundle size.** Everything is free and open source ($0). Because I have not measured the bundle, these are **targets to enforce**, not claims: keep first-load JavaScript for the sign-in route lean, keep read-only list and detail pages close to zero client JavaScript beyond the shell, and check every route with `@next/bundle-analyzer` at the end of each slice. Icons are imported individually through the wrapper and `optimizePackageImports`.

---

## 7. State management

| State | Where it lives |
| --- | --- |
| Filters, tabs, sort, cursor, selected record in a drawer | URL search params |
| Server data in islands | TanStack Query |
| Sheet open or closed, selections, wizard step, form fields | Component state and React Hook Form |
| Theme (`light`, `dark`, `system`) and density | Cookies read on the server (no flash) |
| Auth and role | The session, via `GET /me` in the shell, passed down; the API still enforces |

No Redux, Zustand or context stores. If a selection must persist across pages (for example multi-page bulk actions), introduce a small store then, not before.

---

## 8. Theming and fonts

- The root layout reads the `parity-theme` cookie (`lib/theme/server.ts`) and sets `data-theme` on `<html>` for `light` and `dark`. For `system`, or no cookie, it sets nothing and a blocking script, the static file `public/theme-init.js`, sets the attribute from `prefers-color-scheme` before first paint. A static file fits a strict CSP (nonce strategy is an open item, section 2). `<html>` carries `suppressHydrationWarning` because of that script, and nothing else does. Reading the cookie in the root layout makes every route dynamic, which this app accepts because its pages forward the session cookie anyway. The pure rules (cookie name, parsing) live in `lib/theme/theme.ts`; the script cannot import them, so a test runs the real script file against them.
- Fonts are loaded in one `fonts.ts` with `subsets: ["latin", "latin-ext"]` written out in each call (next/font rejects a shared constant). A dev-only glyph page (`/dev/glyphs`) prints `₦1,234,567.89` in all three families, and the first slice must pass it.
- Tokens and the Tailwind mapping are exactly those in DESIGN.md.

---

## 9. Routing and project structure

```
apps/web/
  app/
    (public)/sign-in/page.tsx
    (app)/
      layout.tsx                 shell: tabs, health strip, palette, receipt host
      page.tsx                   Today
      records/                   page.tsx, [id]/page.tsx
      matches/                   page.tsx, [id]/page.tsx
      exceptions/                page.tsx, [id]/page.tsx
      imports/                   page.tsx, new/page.tsx, [id]/page.tsx
      events/  audit/  account/
      ops/                       Admin
      admin/                     users, accounts, rules, simulator
    (dev)/dev/                   glyphs, states, gallery  (404 in production: layout.tsx + lib/dev.ts)
    error.tsx  not-found.tsx  global-error.tsx  forbidden.tsx
    fonts.ts  globals.css  layout.tsx
  components/
    ui/                          Button, Input, Select, Sheet, Tabs nav, Table, Slip, StatusMark, Skeleton, EmptyState, ErrorState, Receipt
    domain/                      Money, DateTime, RecordsFrame, RecordsTable, RecordsSkeleton, RecordsView, Trail, Ruler, Stamp, Reference, Timeline, EvidenceList, ConsequenceSheet, ReasonField
    islands/                     ThemeToggle, MoneyCopy, HealthStrip, AutoRefresh, CommandPalette, ManualMatch, ImportWizard, ...
    icons/                       Icon.tsx (the only importer of Phosphor), custom icons
  lib/
    api/                         create-api, fetcher, errors, server, browser, mode, mock/ (T0.14)
    format/                      money, date (WAT), record-kind, reference
    records/                     load (RecordsLoad), failure-copy, fixtures (ADR 0012)
    theme/                       theme (pure rules), server (cookie read)
    hooks/                       useHotkeys, useOnline, useIdempotencyKey
    dev.ts                       devRoutesEnabled, the production guard for (dev) routes
  public/theme-init.js           the no-flash script, served as a static file
  test/                          Vitest files (run from the repo root); imports are relative, there is no @/ alias
  proxy.ts                       mock scenario header (T0.14, development and test only); UX redirects only after that (S1)
```

`apps/web/tsconfig.json` overrides the base for Next: `moduleResolution: bundler`, DOM libs, `jsx: react-jsx`, the `next` plugin, and `types: ["node"]` (ADR 0001 point 4 allows it for packages that need Node, and Next's server code reads `process.env`). The `typecheck` script runs `next typegen` first, which generates the git-ignored `next-env.d.ts`.

**Rules.** `apps/web` imports only `packages/contracts` (never `db`, `application` or `domain`). Client components stay small and at the leaves. Anything that decides business rules stays in the API. Enforce with lint boundary rules.

### 9.1 Auth in the frontend

Single origin (ARCHITECTURE.md 3.4): a reverse proxy in Compose and production, a Next rewrite in development. Server components forward the cookie. The `proxy.ts` file (Next 16's name for middleware) redirects unauthenticated users to sign-in **for UX only**. The API is the authority. A 401 from any call routes to sign-in with the session-ended notice, and a 403 renders the forbidden page naming the role needed.

---

## 10. Error handling

- `ApiError` carries `kind` and `code` (section 4.1). A single mapper turns them into UI: field errors, a conflict banner, a consequence-sheet message, a receipt strip, or an error state.
- Route segments get `error.tsx`. The root gets `global-error.tsx`. Panels catch their own errors.
- Every error state shows the correlation id and says what is safe (DESIGN.md section 8).
- A Server Component catches `ApiError` itself: a production build does not pass its fields on to `error.tsx`. The records page turns a failure into plain data (`RecordsLoad`) and a view draws it (ADR 0012); other screens follow that shape.
- Network failure becomes the offline strip and disabled mutations, not an error page.

---

## 11. Testing

| Layer | Tool | What it covers |
| --- | --- | --- |
| Components | Vitest and Testing Library | Stateful pieces: manual match builder (totals, reason rule, conflict), consequence sheet, import wizard steps, forms and error mapping. **Query by role and label only**, never by class names. **No snapshot tests** |
| Pure logic | Vitest | Money parsing and formatting (BigInt, negatives, dimming), WAT formatting, reference formatting, trail-to-sentence, the audit-action-to-sentence mapping |
| End to end | Playwright | One core flow: sign in, open an exception, comment, manual match, unreconcile, see the conflict banner when two sessions collide. Plus the import flow |
| Accessibility | `@axe-core/playwright` | Every screen's main states, in light and dark, at 360 and 1280 |
| Visual review | Manual screenshot loop (Prompt 7) | Mobile and desktop, light and dark, each slice |
| Contract drift | Zod response validation in dev and test, plus a CI check that regenerated OpenAPI matches the committed copy (built in T13.14) | Frontend and API disagree |

### 11.1 Mock mode and state pages

Slices are built against the contract before the backend exists:

- `lib/api` exposes the same typed methods. A **mock implementation** reads fixtures derived from `seed_dev.sql` (the simulator dataset joins when a screen needs it). It is selected by `API_MODE=mock`, set in `apps/web/.env.local`, and is refused outside development and test (ADR 0014).
- A query parameter `?scenario=` switches mock behaviour in development: `ok`, `empty`, `error` and `slow` exist (T0.14, `proxy.ts` carries the parameter to the server API client). `conflict`, `offline` and `forbidden` arrive with the first screen that needs them. The dev-only `/dev/states` route is meant to list every screen and scenario so the hard-to-reach states (conflict, partial failure) can be seen and tested without staging them. Today it draws the records screen from fixtures, and the scenarios are reached by URL, such as `/records?scenario=error`.
- Swapping in the real backend changes one environment variable, not any component.

`/dev/states` (T0.12) draws the records screen in each state from fixtures: loading, success, partial, empty, and each kind of error and permission failure. Those fixtures are hand-made for visual states, some deliberately outside the contract, so they stay separate from the mock's seed fixtures (ADR 0014).

This replaces Storybook and MSW (two heavy dependencies) with a small in-repo mechanism.

---

## 12. Performance

- No request waterfalls: sibling panels are separate async components that fetch in parallel.
- Keyset pagination, 50 rows per page, no client-side total counts.
- Trails are computed by the API (BACKEND_CONTRACT.md 4.3). The frontend only draws them.
- Images are not used. Fonts are `display: swap` with a metric-compatible fallback stack.
- Per-route bundle review at the end of every slice (section 6).

---

## 13. Security (frontend)

- No secrets in the client bundle. Only `API_INTERNAL_URL` (server-only) and the `NEXT_PUBLIC_DEMO` flag.
- No tokens in browser storage. The session is an `HttpOnly` cookie.
- User-generated and provider-generated text (comments, references, payload fields) is rendered as text. Payload viewers show parsed JSON as text nodes, never as HTML.
- CSP strategy: to settle in slice S1 (nonce handling for Next's inline scripts versus a documented, narrower relaxation).
- The hosted demo's one-click Viewer sign-in uses a server route, so no demo password ships in the bundle.

---

## 14. Open items

| Item | Settle in |
| --- | --- |
| Zod 4 and `@hookform/resolvers` compatibility | Slice S1 |
| Next.js `proxy` for sign-in redirects (the file name is settled: T0.14, ADR 0014) | Slice S1 |
| CSP and nonce strategy | Slice S1 |
| Large-file uploads through the dev rewrite | Slice S3 |
| Base UI components and props needed (dialog, popover, menu, select, tooltip) at the installed version | Slice S1 |
| Trail derivation latency at 100k records | Slice S2 |
