# ADR 0010: Money formatting and the glyph page (T0.10)

Status: In progress, 7 Dec 2026 (task T0.10). Part A (the formatter) is done. Part B (the `<Money>`
component and `/dev/glyphs`) will add its decisions here.

## Context

BUILD_PLAN T0.10 asks for a dev-only glyph page and the `<Money>` component. The task is split in
two: Part A is the pure formatting logic and its tests, Part B is the component and the page.
DESIGN.md section 4.1 said negatives are `(150.00)`, while the glyph test string in section 1.3
used `(₦150.00)`. It had to pick one before code existed.

## Decisions, Part A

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
   `minor-out-of-range`, `currency-malformed`). The component can show an "invalid amount" mark and
   a test can tell the cases apart. The input type is wider than the contract's `Money` on purpose,
   because response validation in T0.11 is development-only.
5. **No runtime import of `@parity/contracts` in the formatter.** It keeps its own copy of the two
   patterns. `test/money-format.test.ts` runs both against the same fixed and generated samples,
   so a change to the contract that the formatter does not follow fails the build. (T0.11 is still
   the first web code to import the package at runtime.)
6. **Two decimals for every currency.** The contract carries no currency exponent and REQUIREMENTS
   says NGN only for the MVP. A currency with another exponent needs the contract to say so first.
7. **The pieces are returned, not only the string.** `lead`, `symbol`, `separator`, `integer`,
   `fraction` and `close` are what the component draws; joined, they are `text`, which is also the
   copy text. `spoken` (for screen readers) and `title` (`970000 kobo`) come from the same place.

## Not covered yet

- The component, the copy behaviour, the glyph page and the dev-only guard (Part B).
- Never run in a real browser: whether the ₦ renders in each family (Part B, Rendered Fonts panel).