# ADR 0010: Money formatting, the Money component and the glyph page (T0.10)

Status: Accepted, 9 Dec 2026 (task T0.10)

## Context

BUILD_PLAN T0.10 asks for a dev-only glyph page and the `<Money>` component. The task was split in
two: Part A is the pure formatting logic and its tests, Part B is the component and the page.
DESIGN.md section 4.1 said negatives are `(150.00)`, while the glyph test string in section 1.3
used `(₦150.00)`. It had to pick one before code existed.

## Decisions, Part A (formatting)

1. **The symbol is inside the parentheses: `(₦150.00)`.** What you see is what you copy, and it
   matches the glyph test string. DESIGN.md section 4.1 is updated. A positive difference is
   `+₦150.00` and a zero difference is `₦0.00`, so the symbol is always present.
2. **Danger colour only for a non-zero difference.** A negative plain amount is still shown in
   parentheses but stays in ink. This follows the "danger is reserved for money that disagrees" rule.
   The formatter takes a mode (`amount` or `difference`) and returns the tone, so the rule is tested
   in one place and the component only draws it.
3. **Hand-written BigInt grouping, no `Intl`, no floats.** The output does not depend on the
   visitor's locale, and amounts above 2^53 keep every digit. The tests use `Intl` as an independent
   oracle for the grouping; production code never does.
4. **A typed result, not an exception.** `formatMoney` returns `{ ok: true, ... }` or
   `{ ok: false, reason }` with four reasons (`minor-not-text`, `minor-malformed`,
   `minor-out-of-range`, `currency-malformed`). The input type is wider than the contract's `Money`
   on purpose, because response validation in T0.11 is development-only.
5. **No runtime import of `@parity/contracts` in the formatter.** It keeps its own copy of the two
   patterns. `test/money-format.test.ts` runs both against the same fixed and generated samples,
   so a change to the contract that the formatter does not follow fails the build. (The API client of
   T0.11, ADR 0011, is the first web code to import the package at runtime.)
6. **Two decimals for every currency.** The contract carries no currency exponent and REQUIREMENTS
   says NGN only for the MVP. A currency with another exponent needs the contract to say so first.
7. **The pieces are returned, not only the string.** `lead`, `symbol`, `separator`, `integer`,
   `fraction` and `close` are what the component draws; joined, they are `text`, which is also the
   copy text. `spoken` (for screen readers) and `title` (`970000 kobo`) come from the same place.

## Decisions, Part B (component and page)

8. **`<Money>` is a Server Component.** A plain `<span>` with no JavaScript. Only `copyable` pulls in
   the small `MoneyCopy` client island, so a table of figures does not get a tab stop per row. T0.12
   decides where copy is on.
   Settled in T0.12 (ADR 0012): the records table and cards do not use `copyable`.
9. **Screen readers get one sentence.** The drawn pieces are `aria-hidden`, and a visually hidden
   `spoken` text is read instead ("minus ₦150.00"). A copyable figure is a button named "Copy minus
   ₦150.00".
10. **Interim copy feedback, until the receipt strip (S1).** There is no strip yet, and a silent copy
    would break "never fail silently". A small "Copied" or "Copy failed" label sits beside the figure
    for 1.5 seconds. It is absolutely positioned, so nothing shifts, and a `role="status"` region
    announces it ("Copied minus ₦150.00", "Copy failed for minus ₦150.00"). A missing, insecure or
    refused clipboard, and one that does not answer within 2 seconds, all end as "Copy failed". The strip replaces this when it exists. Nothing
    animates, so reduced motion needs no special case.
11. **Colour.** In ink the integer and brackets are ink and the symbol, point and kobo digits are
    muted. A non-zero difference is danger all the way through; a zero difference is muted.
12. **An invalid amount shows an "Invalid amount" mark** (words, not colour alone) with the reason in
    its tooltip. It is never copyable and never shows a guessed figure.
13. **Closing bracket hangs.** A figure without one reserves an invisible `)`, so decimal points line
    up in a column.
14. **Dev-only means 404 in production.** `app/(dev)/dev/layout.tsx` calls `notFound()` unless
    `devRoutesEnabled(process.env.NODE_ENV)` is true. That function is an allow-list
    (`development` and `test`), so an unset or unknown value is a 404 too. The page code is still in
    the build; it is just unreachable. `pnpm start` runs a production build, so `/dev/glyphs` is only
    visible under `pnpm dev`.
15. **The `latin-ext` guard protects the preload, not a visible failure.** Two attempts to show a
    latin-only failure showed nothing. Latin-only copies of the fonts on the glyph page looked
    identical to the real rows, and later, editing a real call to `subsets: ["latin"]` still drew the
    ₦ from the family's own network file (Rendered Fonts: same family, Network resource). The cause is
    in next/font's Google loader (read in 16.4.6): it asks Google for the whole CSS, downloads every
    file, and keeps every `@font-face` with its unicode-range. `subsets` only marks which files get a
    preload link. So latin only costs a late ₦ that can flash in a fallback font, not a missing one.
    `test/fonts.test.ts` reads the source, because next/font options exist only at build time, and
    fails if any call in `app/fonts.ts` loses `latin-ext`. DESIGN.md 1.3, BUILD_PLAN T0.10, UI_SLICES
    S0 and the `fonts.ts` comment said latin only "silently draws a system font" and "visibly fails";
    they are corrected. (Two loads of one family do share the CSS name `Fraunces`, which review 1
    blamed. That is true but was not the cause.)
16. **Money samples live on the glyph page for now,** so alignment and every state can be reviewed
    before any real screen uses `<Money>`. The `/dev/gallery` route will take them later. The widest
    figure (int64 maximum) sits outside the table, because one very wide cell widens its whole
    column and pushes the short figures off a narrow screen. The table's first column is sticky, so
    a row can be named while the figures scroll.
17. **Touch targets.** A copy button is 24px high everywhere and 44px on a coarse pointer
    (`pointer-coarse:`), with negative margin cancelling its padding so the figure keeps its place.

## Review log

- 8 Dec 2026, first screenshots (360px and 1280px, light and dark): the latin-only copies did not
  demonstrate anything (decision 15); the 360px table hid the Plain column behind the widest row and
  scrolled with no row labels; the Sizes block's "inherit" and "figure" looked identical and its
  label broke mid-word. All fixed. Desktop alignment, colour tones and invalid marks were fine.

- 8 Dec 2026, second review (Rendered Fonts and a latin-only edit by hand): the lone ₦ is drawn by
  Fraunces, Source Sans 3 and Source Code Pro from network files, and a latin-only edit changed
  nothing, which exposed the wrong premise fixed in decision 15. The 360px table now shows labels
  and the Plain column with the Copyable column peeking in; clipped fragments beside the sticky
  column are the normal look of a sticky column, and the widest-figure box got Plain and Copyable
  labels.

- 9 Dec 2026, real device: a tap on a copy button gave neither a copy nor a label. Cause not yet
  known. Candidates: the Plain column was tapped (it is not a button), the button was not hydrated
  on the phone, or the clipboard promise never settled. The last one was reproducible in a test and
  is fixed: a 2 second deadline turns it into "Copy failed".

## Not verified by tests

- That a latin-only call makes the ₦ flash in a fallback font while it loads: expected from how the
  browser handles unicode-range, not observed.
- A successful copy on a real device: it needs HTTPS, and no screen uses `<Money copyable>`
  yet (T0.12 does not, ADR 0012).
- A screen reader reading the spoken text and the status announcements: covered in markup by tests,
  not heard.

## Checked by the project owner, 9 Dec 2026

- Rendered Fonts for the lone ₦ names Fraunces, Source Sans 3 and Source Code Pro, from network files.
- The glyph page at 360px and 1280px, in light and dark.
- A production build answers 404 for `/dev/glyphs` under `build` and `start`.
- On desktop a copyable figure copies the displayed text and shows "Copied".
- On a phone over plain `http` a copy button shows "Copy failed". The dev server first had to list
  the phone's address in `allowedDevOrigins`; until then client components did not respond at all.
