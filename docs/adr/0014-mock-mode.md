# ADR 0014: Mock mode (T0.14)

Status: Accepted, 10 Dec 2026 (task T0.14)

## Context

BUILD_PLAN T0.14 asks for `API_MODE=mock`, a mock implementation of the API client backed by
fixtures from `seed_dev.sql`, and a `?scenario=` switch. FRONTEND_ARCHITECTURE.md 11.1 wants
screens built against the contract before the backend exists, and the records page (T0.12) is the
first one that can prove it.

## Decisions

1. **One seam.** `serverApi()` returns the real client or the mock, and both are the `Api` type.
   Pages and components do not change and cannot tell which they have. `API_MODE` is `real` (also
   when unset or empty) or `mock`. Any other value throws, so a typo never quietly uses the real
   API.
2. **Development and test only.** `API_MODE=mock` throws unless `NODE_ENV` is `development` or
   `test`, the same allow-list as `devRoutesEnabled`. A reconciliation tool must never show invented
   money, and a NODE_ENV nobody set counts as production. It throws and never falls back to real.
3. **The scenario comes from the URL, through `proxy.ts`.** A Server Component does not see the
   query string unless every page passes `searchParams` down, which would put mock code in every
   page. `proxy.ts` copies `?scenario=` into an `x-mock-scenario` request header and `serverApi`
   reads it. The proxy does nothing unless mock mode is on. It first drops a header the browser sent,
   so only the URL can choose, and it replaces a value that cannot be a header (a newline, non-ASCII,
   over 64 characters) so a bad URL cannot turn into a 500 for the whole site. It does not judge the
   value: `serverApi` does, and an unknown scenario throws `Unknown mock scenario "erorr". Use one
   of: ok, empty, error, slow.` There is no fallback to `ok`, because a typo that quietly shows
   the happy path is the failure this tool exists to prevent. A blank `?scenario=` is `ok`.
4. **`proxy.ts` is the Next 16 name for `middleware`.** This is its first use in the repo. The
   sign-in redirect (S1, FRONTEND_ARCHITECTURE.md 9.1) joins this file. The matcher skips `/api`,
   Next's own files and anything with a dot.
5. **Four scenarios,** the ones the Build text names. `ok` serves the 29 seeded records. `empty`
   serves no records. `error` throws the `ApiError` of a 500 `INTERNAL_ERROR` problem body with the
   correlation id `c-6d6f636b` ("mock" in hex, so it passes the contract's id pattern). The body goes
   through the real `errorFromResponse`, so the UI gets the error the API would give it. `slow` waits
   3 seconds and then answers like `ok`. It honours an abort and stays under the fetcher's 10 second
   timeout, so it shows the skeleton and not a timeout. `conflict`, `offline` and `forbidden`
   (FRONTEND_ARCHITECTURE.md 11.1) wait for the first screen that needs them.
6. **The mock keeps the contract, not only the happy shape.** Newest first, ties by id, voided
   records left out. `limit` and `cursor` are validated with the contract's own
   `PaginationQuerySchema`; a bad value is `VALIDATION_FAILED` with field errors, and a cursor the
   mock did not issue is a field error with code `INVALID_CURSOR`. Validation runs before the
   scenario, as in the API. The records page does not paginate yet (ADR 0012), but a mock that
   ignored the parameters would hide mistakes until the real API found them. Each call returns a
   copy, so a caller cannot change the fixture.
7. **Its own fixture, copied from `seed_dev.sql`.** `lib/api/mock/seed-records.ts` holds the 29
   records. `api-mock-seed.test.ts` parses the SQL and compares field by field, so the two cannot
   drift apart without a failing test. This supersedes ADR 0012 decision 7: the mock does not reuse
   `lib/records/fixtures.ts`, because `SAMPLE_ROWS` has rows outside the contract on purpose (an
   amount of `12.5`) to show how the screen copes. Those stay for `/dev/states`.
8. **Set it in `apps/web/.env.local`,** not the root `.env`, which Next does not read, and not in an
   npm script, because `API_MODE=mock next dev` does not work in Windows cmd.
9. **`browserApi` is not mocked.** No client component calls it yet. A browser mock needs a
   `NEXT_PUBLIC_` variable and the scenario from `window.location`. Add it with the first island that
   fetches.

## Using it

Put `API_MODE=mock` in `apps/web/.env.local`, restart `pnpm dev`, stop the API, and open
`/records`, `/records?scenario=empty`, `/records?scenario=error` or `/records?scenario=slow`.
Remove the line, or set `API_MODE=real`, to use the API again.

## Consequences and not covered

- The Retry link on the records page goes to plain `/records`, so retrying the `error` scenario
  shows `ok`. The page does not know about mock mode, and that is the point. Type the URL again to
  see the error again.
- `/dev/states` does not list the scenarios yet. They are reached by URL.
- Changing `API_MODE` needs a restart of `next dev`. Changing `?scenario=` does not.
- Checked by Vitest: the parsing rules, every scenario, pagination and its errors, the fixture
  against the SQL, the proxy's header rules, and `serverApi` in both modes. Checked by running Next
  16.4.6 with a temporary app that reuses `lib/api`, `proxy.ts` and `loadRecords`: the four scenarios,
  a typo, a blank value, a newline, a header sent by the browser, real mode ignoring the scenario,
  and a production build refusing `API_MODE=mock` (it lists the proxy as "Proxy (Middleware)").
- Not checked: the records page itself drawn in a browser from the mock (the project owner's
  screenshot pass), and Playwright.
