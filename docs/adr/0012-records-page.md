# ADR 0012: Records page (T0.12)

Status: Accepted, 9 Dec 2026 (task T0.12)

## Context

BUILD_PLAN T0.12 asks for a Server Component that fetches `GET /records` through the API client and
renders a semantic table with `<Money>`. It is the first screen, so it also settles how a screen
handles loading, empty, error and permission failures.

## Decisions

1. **A table from 768px and statement cards below it** (DESIGN.md 3.4), both drawn from the same
   rows. CSS shows one and removes the other from the accessibility tree. Account and Net leave
   between 768 and 1239px. A card shows the net only when it differs from the amount.
2. **A failed load is data, not a thrown error.** `loadRecords` turns an `ApiError` into
   `RecordsLoad`, and `RecordsView` draws it. A production build drops an error's fields at
   `error.tsx`, and the reference (the correlation id) must reach the screen. Anything that is not an
   `ApiError`, such as a bad `API_INTERNAL_URL`, is still thrown.
3. **Retry is a plain link** to the same page, so the screen has no client JavaScript. It is left out
   for sign-in and role failures, where trying again cannot help.
4. **No trail column, no row link, no pagination.** There is no trail data (ADR 0008), no record
   page (S2) and no history for "Newer". When the API cuts the list, the page says so
   ("Showing the newest 50 records"), so it never looks complete when it is not. No cursor is read
   from the URL.
5. **The sign-in failure shows a message, not a redirect**, because there is no sign-in page yet.
6. **Dates are formatted by us**, in WAT with a constant label. `Intl` supplies numeric parts and
   the month names are written out, because `en-GB` spells September "Sept". A date that does not
   exist (30 February) is invalid, since `Date.parse` quietly moves it to March.
7. **`/dev/states`** draws every state from fixtures, because mock mode is T0.14. The fixtures are
   in `lib/records` so that mode can reuse them. Settled in T0.14 (ADR 0014): it does not, because
   `SAMPLE_ROWS` holds rows outside the contract on purpose (an amount of `12.5`). Mock mode has its
   own fixture, copied from `seed_dev.sql`.
8. **Additions to DESIGN.md:** the record kind names (4.8), the Error and Locked icons, and three
   lines of copy. Table rows have no hover colour, since a row is not clickable.
9. **Nothing in the table is `copyable`.** DESIGN.md makes copy opt-in so a table of figures is not
   full of tab stops, and a list of records has no figure worth copying yet.
10. **Fixed column widths, shared by the table and its skeleton** (`table-fixed` and a `colgroup`).
    Automatic layout sized columns by their content, so the headers jumped sideways when the rows
    replaced the skeleton, and the Amount and Net columns drifted from one table to the next. A
    money column's header reserves the width of the hanging bracket, so it ends where the decimals
    end. The external id is shown under the reference only when it differs from it. Found in the
    first screenshot review.
11. **The page's `<h1>` uses the h2 style.** Every page needs an h1, and the shell has none of its own.

## Consequences and not covered

- The skeleton has 8 rows, so the content below the header moves down when more arrive. Nothing above
  the rows moves.
- Offline is the shell's job (S1). The page has no strip of its own.
- Not checked: the layout in a browser at 360, 768 and 1280px in both themes, and axe. Both are the
  project owner's screenshot and extension pass.
- Checked with a temporary run of the real Next app against the real Fastify app, with an in-memory
  repository and stubbed fonts: 29, 0 and 60 records, the API off, and the dev flag off. Not checked
  against Postgres.
