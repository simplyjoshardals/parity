# DESIGN.md: Parity (Ledger direction)

Status: Draft v1 (Prompt 4, step 3). Paste this file into every UI prompt. Inputs: REQUIREMENTS.md, ARCHITECTURE.md v2.1, DATA_MODEL.md, BACKEND_CONTRACT.md.

---

## 0. Identity and rules

**Product name: Parity.** Three sources (your records, the provider, the bank) that agree are in parity. The product's job is to show where they don't.

**Mark.** The *trail*: four connected nodes with one link missing. In the logo the gap is closed when the page has finished loading (200ms, reduced-motion: static and closed). In the product the same shape is the data glyph (section 4.4). One shape, used everywhere, is what makes the interface recognisable.

**One-line brief.** A calm, printed statement for people who care about being exactly right. It should feel like a well-set ledger, not a SaaS template.

### Principles

1. **Show where the trail breaks.** Every list and every detail leads the eye to the point of disagreement.
2. **Numbers are the interface.** Money is set in monospace, right-aligned, with kobo dimmed. Nothing decorative may compete with a figure.
3. **State what is safe.** Errors and confirmations say what changed and what did not.
4. **Shape before colour.** Status is carried by shape and text first. Colour only reinforces.
5. **Restraint.** One accent colour, one display typeface, no shadows.

### The gimmick budget

One memorable gesture per screen, never more. The gestures are: the trail (everywhere, quietly), the three rulers (Today), the ink stamp (final states on detail pages), the settle motion (a match applied), the login vignette, and the print brief. If a screen already has its gesture, a new idea waits.

### Banned list

Gradients. Glassmorphism and blur. Soft box shadows. Blobs and abstract illustrations. Stock illustrations. Emoji as icons. Sparkle or "AI" icons. Rainbow badge pills. Pie and donut charts. Count-up number animations. Confetti. "Oops", "Whoops", exclamation marks. Gradient text. Avatar-and-greeting hero banners.

---

## 1. Design tokens

### 1.1 Colour (CSS variables)

All text pairs below were checked for contrast. The lowest text ratio in either theme is 4.7:1 (small text on a tinted chip), above the AA minimum of 4.5:1. Input borders are at least 3.4:1 against their surface.

```css
/* app/globals.css (excerpt). :root is the light theme. */
:root {
  --paper: #F7F3EA;        /* page background */
  --sheet: #FFFDF8;        /* the content sheet, cards ("slips") */
  --sunk:  #EFE9DA;        /* inputs, code, quiet wells */
  --ink:   #1F2A24;        /* primary text */
  --muted: #5B665F;        /* secondary text, kobo digits */
  --rule:  #DDD6C6;        /* hairlines */
  --rule-strong: #8A8270;  /* input borders, double rules, overlay edges */
  --accent: #1F5D46;       /* ledger green: links, primary action, "matched" */
  --accent-ink: #FFFFFF;   /* text on accent */
  --accent-soft: #DCE9E1;
  --danger: #B3341F;       /* money that disagrees. Reserved. */
  --danger-soft: #F3DCD5;
  --warning: #8A5A00;      /* waiting, stale, pending */
  --warning-soft: #F1E3C4;
  --positive: #1F6B3A;
  --focus: #1F2A24;
  --hatch: rgba(179, 52, 31, 0.45);   /* disputed amounts */
  --backdrop: rgba(18, 22, 18, 0.45);
  color-scheme: light;
}

[data-theme="dark"] {
  --paper: #121612;
  --sheet: #1A201B;
  --sunk:  #0E120E;
  --ink:   #EDE8DA;
  --muted: #A3AB9F;
  --rule:  #2C352E;
  --rule-strong: #6E7B6C;
  --accent: #6FCF9B;
  --accent-ink: #121612;   /* dark text on the light accent */
  --accent-soft: #22372B;
  --danger: #FF8A73;
  --danger-soft: #3A2420;
  --warning: #E3B341;
  --warning-soft: #3A3018;
  --positive: #7BD99A;
  --focus: #EDE8DA;
  --hatch: rgba(255, 138, 115, 0.5);
  --backdrop: rgba(0, 0, 0, 0.6);
  color-scheme: dark;
}
```

| Pair | Light | Dark |
| --- | --- | --- |
| Ink on paper / sheet | 13.4 / 14.6 | 14.9 / 13.5 |
| Muted on paper / sheet / sunk | 5.4 / 5.9 / 4.9 | 7.7 / 7.0 / 8.0 |
| Accent on paper | 7.0 | 9.6 |
| Danger on paper | 5.5 | 7.9 |
| Warning on paper | 5.4 | 9.4 |
| Primary button text on accent | 7.7 | 9.6 |
| Danger text on danger-soft chip | 4.7 | 6.3 |
| Input border on sheet | 3.8 | 3.7 |

**Colour rules.**

- **Danger is reserved for money that disagrees** (a non-zero difference, a missing amount). It is not used for generic errors, validation text, or destructive buttons. Those use ink plus an icon, with the button label carrying the severity.
- Accent means "matched, in agreement, primary action". Warning means "waiting or stale". Nothing else is coloured.
- Never put text on `--accent-soft` other than ink or accent.

### 1.2 Theme switching

`<html data-theme="light|dark">`. The choice (`light`, `dark` or `system`) is stored in a cookie named `parity-theme`. The cookie is written by the theme control in the browser (`Path=/`, one year, `SameSite=Lax`; it holds no secret, so it is not `HttpOnly`). The server reads it and renders `data-theme` for `light` and `dark`. For `system`, or no cookie, the server cannot know the operating system's choice and renders no attribute; a small blocking script, the static file `public/theme-init.js` (no `async` or `defer`, so it runs before first paint), sets `data-theme` from `prefers-color-scheme`. A static file rather than an inline script keeps a strict Content-Security-Policy possible. `<html>` carries `suppressHydrationWarning`, and only `<html>`, because the script may change the attribute before React hydrates. While `system` is selected the theme control follows the operating system if it changes with the page open. Dark mode is designed, not inverted (section 2).

### 1.3 Typography

| Role | Family | Used for |
| --- | --- | --- |
| Display | **Fraunces** | Page titles, the headline sentence on Today, empty-state lines, stamps' surrounding copy. **Never in tables or forms.** |
| UI | **Source Sans 3** | All interface text |
| Mono | **Source Code Pro** | Money, references, ids, timestamps in tables, code and payload views |

All three contain the Naira sign (₦, U+20A6), but only in their **`latin-ext`** subset. next/font keeps every subset's file and lets the browser fetch the one it needs, so loading only `latin` does not remove ₦. It leaves latin-ext out of the preload, so the ₦ arrives late and can flash in a fallback font. The font loader must request both subsets so ₦ is preloaded:

```ts
// app/fonts.ts (shortened; the real file has all three families)
import { Fraunces, Source_Sans_3, Source_Code_Pro } from "next/font/google";

export const fraunces = Fraunces({
  subsets: ["latin", "latin-ext"], // latin-ext is preloaded this way: that is where ₦ lives
  axes: ["opsz"],
  variable: "--font-fraunces",
  display: "swap",
});
// Source_Sans_3 and Source_Code_Pro: the same options without axes.
```

`subsets` must be written out as a literal in every call. next/font reads its options at build time, and a shared constant or a shorthand key fails with "Unexpected key" (found in T0.9). All three families are variable fonts, so no weight is listed. Fraunces also loads its `opsz` (optical size) axis, which the browser applies automatically to larger text. The files are downloaded from Google Fonts during `next dev` and `next build` and then served from our own origin; the first run needs internet access.

**Glyph test page (build this in slice S0).** A dev-only route rendering `₦1,234,567.89   (₦150.00)   −₦9,700.00` in all three families, with the browser's "Rendered Fonts" panel open, must show the intended family for ₦ in each. A latin-only loader is not a visible failure with next/font (see above), so `test/fonts.test.ts` fails if any font call loses `latin-ext` instead. The third string is raw font-coverage text (a true minus, U+2212), not `Money` output: `Money` never prints a minus. The page is `/dev/glyphs`, served by `pnpm dev` only; a production build, including `pnpm start`, answers 404.

**Scale**

| Token | Size / line | Family, weight | Use |
| --- | --- | --- | --- |
| `text-caption` | 12 / 16 | UI 600, uppercase, +0.06em | Column headers, section labels |
| `text-small` | 13 / 18 | UI 400 | Secondary lines, helper text |
| `text-body` | 15 / 22 | UI 400 | Default |
| `text-table` | 14 / 20 | UI 400, mono for figures | Table cells |
| `text-lead` | 17 / 26 | UI 400 | Intro sentences |
| `text-h3` | 20 / 28 | UI 600 | Section titles |
| `text-h2` | 26 / 32 | Display 600 | Page titles on detail pages |
| `text-h1` | 34 / 40 | Display 600 | Today headline sentence |
| `text-figure` | 15 / 22 | Mono 500 | Inline money |
| `text-figure-lg` | 28 / 32 | Mono 500 | Big figures (detail headers) |

Body text never goes below 14px. Mono figures use `font-variant-numeric: tabular-nums` as a safeguard.

### 1.4 Spacing, radius, borders, elevation

- **Spacing:** 4px base. Scale: 0, 2, 4, 8, 12, 16, 24, 32, 48, 64.
- **Row height:** 44px (comfortable, default), 36px (compact, a Records toggle stored in a cookie). Touch targets are at least 44px on touch devices and never below 24px anywhere.
- **Radius:** 2px for controls, slips and sheets. Trail nodes are circles. Nothing is rounder than that.
- **Borders:** hairline `1px var(--rule)` for structure. `1px var(--rule-strong)` for input borders and overlays. The **double rule** (`border-bottom: 3px double var(--ink)`) is reserved for final totals and the difference row.
- **Elevation:** none. There are no box shadows. Overlays are separated by a strong 1px border plus `--backdrop`. The only outline is the focus ring.
- **Focus ring:** `outline: 2px solid var(--focus); outline-offset: 2px`. The 2px gap shows the surface colour, so the ring stays visible even on an accent button.
- **Hatch:** `repeating-linear-gradient(135deg, var(--hatch) 0 2px, transparent 2px 6px)`. It always marks disputed value.

### 1.5 Tailwind v4 mapping

Tailwind v4 is configured in CSS (no `tailwind.config.js`). The dark variant is switched by the attribute, and the tokens are exposed as utilities that read the variables, so a theme swap needs no rebuild.

```css
@import "tailwindcss";

@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *));

@theme inline {
  /* Remove Tailwind's defaults, so a banned class (shadow, radius above 2px, stock colour) does not compile. */
  --color-*: initial;
  --shadow-*: initial;
  --inset-shadow-*: initial;
  --drop-shadow-*: initial;
  --radius-*: initial;

  --color-paper: var(--paper);
  --color-sheet: var(--sheet);
  --color-sunk: var(--sunk);
  --color-ink: var(--ink);
  --color-muted: var(--muted);
  --color-rule: var(--rule);
  --color-rule-strong: var(--rule-strong);
  --color-accent: var(--accent);
  --color-accent-ink: var(--accent-ink);
  --color-accent-soft: var(--accent-soft);
  --color-danger: var(--danger);
  --color-danger-soft: var(--danger-soft);
  --color-warning: var(--warning);
  --color-warning-soft: var(--warning-soft);
  --color-positive: var(--positive);

  --font-display: var(--font-fraunces), ui-serif, Georgia, serif;
  --font-ui: var(--font-source-sans), ui-sans-serif, system-ui, sans-serif;
  --font-mono: var(--font-source-code), ui-monospace, Menlo, monospace;
  /* Written out in full: with `inline`, var(--font-ui) is never emitted, so Tailwind's base styles would use the system stack. */
  --default-font-family: var(--font-source-sans), ui-sans-serif, system-ui, sans-serif;
  --default-mono-font-family: var(--font-source-code), ui-monospace, Menlo, monospace;

  --radius-control: 2px;

  /* Type scale (section 1.3): --text-caption, --text-small, --text-body, --text-table, --text-lead,
     --text-h3, --text-h2, --text-h1, --text-figure and --text-figure-lg, each with --line-height
     and, where the table gives one, --font-weight (and --letter-spacing for caption). */
}
```

`app/globals.css` holds the complete block. A `text-*` class sets size, line height, weight and tracking only. It does not set the family or the case, so pair `text-caption` with `uppercase`, `text-h1` and `text-h2` with `font-display`, and `text-figure` and `text-figure-lg` with `font-mono`. The motion tokens of section 7 are plain variables on `:root`, not Tailwind theme entries.

Known pitfall: `@theme inline` bakes literal values, which breaks theme switching if a token refers to another token instead of a runtime variable. Here every token refers directly to a runtime variable, which is the supported pattern. Checked in T0.9 against Tailwind 4.3.5: the compiled utilities read the runtime variables (`bg-paper` is `background-color: var(--paper)`), the `dark:` variant follows the attribute, and `shadow-md`, `rounded-xl` and `bg-blue-500` produce no CSS.

---

## 2. Dark mode: "night ledger"

Dark is designed, not inverted.

- Surfaces are green-black (`#121612`, `#1A201B`), never pure black. Text is cream (`#EDE8DA`), never pure white. The warmth comes from the text colour, not from texture.
- The accent becomes a light mint and **button text flips to dark** (`--accent-ink`). The ink focus ring becomes cream.
- Hatch and danger are warmer and lighter (`#FF8A73`) so a disputed figure reads as heat, not as glare.
- Stamps keep their rotation but use the dark-theme colours, with the border stronger and the fill transparent.
- Rules get darker, not lighter. Table row hover is `--sunk`.
- Never use opacity to dim text in dark mode. Use `--muted`, which is contrast-checked.
- Every slice's review includes a dark screenshot.

---

## 3. Layout

### 3.1 The sheet

The page is `--paper`. Content sits on a **sheet** (`--sheet`, 1px `--rule` border, 2px radius) centred at a maximum width of **1240px**, with 24px padding on desktop and 16px on mobile. The index tabs sit on the paper, attached to the top edge of the sheet.

### 3.2 Navigation: index tabs

Top-level sections are **index tabs**: Today, Records, Matches, Exceptions, Imports, Audit. Secondary tools (Events, Ops, Simulator, Users, Accounts, Rules) live under the account menu in an "Admin and tools" group, filtered by role.

- The active tab merges into the sheet (no bottom border) and uses ink text. Inactive tabs sit on paper in muted text.
- Open-exception count appears in the Exceptions tab as a mono figure.
- Semantics: a `<nav aria-label="Sections">` containing links with `aria-current="page"`. These are links styled as tabs, not an ARIA tablist.
- To the right of the tabs: search and command palette trigger (`⌘K` or `Ctrl+K`), theme toggle, account menu.
- Role filtering: a Viewer never sees mutating entry points. Admin-only tools are hidden, not disabled.

### 3.3 Page header anatomy

1. Reference line: `Exceptions › EXC-0001` in mono, muted.
2. Title: Display, h2 (or h1 on Today).
3. Subtitle: one plain sentence in muted lead text.
4. Actions: right-aligned, one primary at most.
5. A hairline rule.

### 3.4 Breakpoints and mobile

| Width | Behaviour |
| --- | --- |
| 360 to 767 | Tabs become a horizontally scrollable strip with scroll-snap and an edge fade. Tables become **statement cards**: each row is a slip with the trail on top, the amount at the right, secondary facts below. Filters open in a full-height sheet. Two-column layouts stack. |
| 768 to 1239 | Tabs fit or scroll. Tables stay tables with lower-priority columns hidden (reference and time stay). Detail pages stack evidence under the money trail. |
| 1240 and up | Full layout: sheet at max width, two-column detail pages. |

Everything works at 360, 768 and 1280.

---

## 4. Foundations

### 4.1 Money

Amounts arrive from the API as `{ minor: "970000", currency: "NGN" }`, where `minor` is a decimal string in kobo. They are parsed with `BigInt` and never with floating point.

`<Money>` rules:

- The symbol `₦` is smaller (0.85em) and muted. The integer part is ink. The decimal point and kobo digits are `--muted`.
- Mono, tabular, **right-aligned** in tables, with right-aligned column headers.
- Thousands separated by commas. Always two decimals. (NGN only in the MVP: the contract carries no currency exponent, so every currency gets two.)
- **Negatives** are written in parentheses with the symbol inside: `(₦150.00)`, never with a minus sign. What is shown is what is copied.
- **Differences** are signed: negative as `(₦150.00)` in danger colour, positive as `+₦150.00` in danger colour. A zero difference shows `₦0.00` in muted ink, never in danger. A negative plain amount (not a difference) keeps the parentheses but stays in ink: danger is only for money that disagrees.
- **Alignment:** the closing parenthesis hangs, and a figure without one reserves an invisible one, so the decimal points line up down a column. The header of a money column reserves the same width, so it ends where the decimals end.
- **An amount that cannot be shown** (not whole digits, outside signed 64-bit, a malformed currency) renders a visible "invalid amount" mark. It never shows a guessed figure.
- **Totals and differences** sit above a double rule.
- Other currencies: show the ISO code before the number (`USD 12.00`).
- Copy is opt-in (`copyable`), so a table of figures is not full of tab stops. A copyable figure is a button, and a click or Enter copies exactly the displayed text. The element's `title` shows the integer kobo. Until the receipt strip exists (S1), a small "Copied" or "Copy failed" label appears beside the figure for 1.5s and is announced through `role="status"`; the strip replaces it. A missing or refused clipboard, or one that does not answer within 2 seconds, shows "Copy failed". Screen readers get one sentence ("minus ₦150.00"), not the drawn pieces.

### 4.2 Dates and times

The business is in Nigeria. All times are shown in **WAT (Africa/Lagos)** with the zone named: `03 Nov 2026, 14:20 WAT`. In tables the date is ink and the time is muted. The relative form (`2h ago`) is secondary, in the tooltip or on a second line. The audit log always shows absolute time. Use `Intl.DateTimeFormat` with `timeZone: "Africa/Lagos"`. The "WAT" label is a constant, because the Intl short name may render as `GMT+1`.

### 4.3 Reference numbers

`EXC-0007`, `MTH-0123`, `IMP-0004`, set in mono. The number comes from the database (`number` column), padded to four digits and then growing. Clicking copies it. Records are identified by their source reference and external id, not by number.

### 4.4 The trail glyph

Four nodes joined by three links: **Order, Charge, Settlement, Bank**. Each link corresponds to a leg of reconciliation.

| Link state | Meaning | Look |
| --- | --- | --- |
| Matched | Active match with no difference | Solid line, both end nodes filled |
| Disputed | Active match with a difference, or an open exception | Line with a gap and a slash through it, right node slashed, danger colour |
| Pending | No match yet, still inside the expected window | Dashed line, right node a hollow ring, warning colour |
| Broken | No match and the window has passed | Gap, right node slashed, danger colour (same shape as disputed, with the cause in the text) |
| Not applicable | This record has no such stage (for example a bank record has no order) | Faint dashed ring, no link |

- **Shape carries meaning first** (filled, ring, slashed, dashed). Colour reinforces.
- The record's own stage has a small outer ring ("you are here").
- Sizes: `xs` 8px nodes (list rows, about 44px wide), `sm` 12px (cards), `lg` 20px (detail headers, labelled with the stage names and amounts).
- **Accessible name:** `role="img"` with a full sentence, for example "Trail: order matched, charge matched, settlement matched, bank discrepancy of ₦150.00." In tables the same text is visually hidden.
- Motion: on a detail page the trail draws left to right (section 7) and stops at the first break.
- How the API derives the states is specified in BACKEND_CONTRACT.md.

### 4.5 The stamp

A rectangular ink stamp for **final states on detail pages only**: `REVERSED`, `VOID`, `RESOLVED`, `WRITTEN OFF`. Never in lists.

- Mono caps, 13px, +0.12em tracking, 2px double border, 3px radius, rotated -2 degrees, opacity 0.92.
- Colour: danger for REVERSED, VOID and WRITTEN OFF; accent for RESOLVED.
- At most one per page, placed at the top right of the header slip.
- `aria-hidden`. The real status is always also present as text (a status mark and a sentence).
- Appears with a press (section 7) only right after the action that produced it.

### 4.6 The rulers (Today)

Three horizontal bars, one per leg: **Order against charge**, **Charge against settlement**, **Settlement against bank**. Each bar represents the value in that leg, split into three segments:

| Segment | Meaning | Look |
| --- | --- | --- |
| Agreed | Value in active matches with no difference | Solid accent |
| Disputed | Value in active matches with a difference | Danger hatch |
| Waiting | Left-side value with no active match in this leg | Outlined, dotted interior, muted |

Below each bar, the three amounts and the percentage agreed, in mono. A visually hidden table repeats the numbers. Segment widths are proportional with a 3px minimum for any non-zero segment. Value is anchored to the left-side record's time, which is why the rulers are consistent within a period (definition in BACKEND_CONTRACT.md).

### 4.7 Status marks (replacing badges)

A status mark is an icon (Phosphor, fill weight) plus a text label, in a 2px-radius box with a hairline border and a soft background only for exceptions. Never a coloured pill.

| Domain | Values |
| --- | --- |
| Exception | open, assigned, in progress, pending approval, resolved |
| Match | active, reversed (plus "difference" as a separate danger mark when the difference is not zero) |
| Import | queued, processing, completed, completed with errors, failed, voided |
| Event | received, processed, awaiting dependency, failed, ignored |
| Job | created, retry, active, completed, cancelled, failed (pg-boss). Dead letter is a queue, not a state |

### 4.8 Record kinds

A record's kind is shown in words, naming the source it came from. Used by the records table and cards now, and by the evidence list later.

| Kind | Shown as |
| --- | --- |
| `internal_payment` | Internal payment |
| `internal_refund` | Internal refund |
| `provider_payment` | Provider payment |
| `provider_refund` | Provider refund |
| `provider_settlement` | Settlement |
| `bank_credit` | Bank credit |
| `bank_debit` | Bank debit |

The external id sits under the reference only when it differs from it. A voided record keeps its row: the amounts and reference are struck through and the word "Voided" (with the Prohibit icon) sits under the kind, so colour and strike-through are never the only signal. Until the trail exists (T2.x), the table has no trail column and the cards have no trail line.

---

## 5. Components

Base UI (headless, unstyled) provides behaviour and accessibility for dialog, popover, menu, select, tooltip and tabs-like patterns. Everything is styled with the tokens above. No pre-styled component library is used.

| Component | Anatomy and rules | States |
| --- | --- | --- |
| **Button** | Primary (accent fill, accent-ink text), secondary (strong border, sheet fill), quiet (text and icon, underline on hover), destructive (secondary with ink, never a red fill). 40px high (44 on touch), label always present, optional leading Phosphor icon (bold). | default, hover, focus, active, disabled, loading (label stays, spinner replaced by a short trail drawing), success flash (no) |
| **Input, Select, Textarea** | Sunk fill, 1px strong border, label above (always visible), helper text below, error text below with icon and `aria-describedby`. Select uses Base UI. | default, focus, filled, disabled, read-only, error |
| **Checkbox, Switch** | Square 2px-radius check; switch used only for theme and compact density | unchecked, checked, indeterminate, disabled |
| **Theme control** | A labelled group ("Theme") of three native radios drawn as one segmented control: Light (SunDim), Dark (MoonStars), System (Desktop). Icon plus visible label in each segment, 44px high, strong border, the checked segment on accent-soft fill with ink text, a fill-weight icon and a 2px accent bottom edge (every segment reserves that edge, transparent when unchecked, and the label weight never changes, so nothing shifts when the choice changes), the others sunk with muted text. Native radios give the arrow-key behaviour. Not a Switch: there are three choices. | light, dark, system, focus (one ring around the segment), keyboard |
| **Slip (card)** | Sheet background, hairline border, 16px padding, optional caption header. Used for exception summary, evidence, ruler panels. No shadow. | default, hover (rule-strong border, only if clickable), selected |
| **Index tabs** | Section 3.2 | default, hover, focus, current |
| **Table** | Semantic `<table>` with fixed column widths (shared with its skeleton, so nothing moves when rows arrive), `<caption>` (visually hidden), `<th scope>`, hairline row rules (no zebra), 44px rows, mono right-aligned figures, trail column on record-like tables, sticky header, sortable headers as buttons with `aria-sort`, row action on the whole row via a real link in the first cell | loading (ruled skeleton), empty, error, row hover (`--sunk`), row focus-within |
| **Pagination** | Keyset: "Newer" and "Older" buttons plus a count line. No page numbers (the data is keyset-paged). | first page, middle, last, loading |
| **Filter bar** | Search field, filter chips as removable text-and-x pairs, a "Clear all" link. State lives in the URL. | none, some, many, narrow (collapses to sheet) |
| **Sheet (dialog)** | Replaces modals. Fade and 4px rise, strong border, backdrop, focus trapped by Base UI, Escape closes, first focus on the first field or the cancel button for destructive sheets. | closed, open, submitting, error, success |
| **Consequence sheet** | For unreconcile, void and write-off. A sentence stating the consequence, a bulleted list of what will change ("Reverse MTH-0012. Free 2 records. Reopen EXC-0007."), a required reason, a verb-labelled button. | idle, submitting, error (problem code shown), conflict |
| **Reason field ("signed note")** | Textarea with faint ruled lines (repeating gradient), character counter, and a preview line `Signed: <name>, <date and time> WAT`. | empty, valid, too long, error |
| **Receipt strip (toast)** | Bottom-left strip, mono reference, an action link ("View audit"), auto-dismiss 6s (paused on hover and focus), `role="status"`. Errors do not auto-dismiss and use `role="alert"`. | enter, hold, exit |
| **Skeleton** | Ruled hairlines the width of expected text with a slow shimmer; table skeleton uses real column widths | shimmer, static (reduced motion) |
| **Empty state** | Large Phosphor duotone icon (thin, 96px), a Display line, a muted sentence, one action (section 8) | first use, filtered, all clear |
| **Error state** | Icon, a plain statement of what is safe, a reference code (the correlation id), Retry | page, panel, inline |
| **Conflict banner** | Sticky at the top of a detail page: "Changed by Bob at 09:41 WAT. Reload to see it." plus a Reload button. Any unsaved comment text is preserved. | hidden, visible |
| **Timeline** | Vertical hairline with entries: time (mono), actor, action sentence, optional reason. System, job and simulator actors use an icon instead of initials. Comments are entries with a body. | loading, empty, long (collapsed middle) |
| **Evidence list** | Rows of record kind icon, reference, amount, source, trail xs. Each row links to the record. | default, voided (struck through) |
| **Command palette** | Base UI dialog with a filter field and a list of destinations and recent references. No third-party dependency. | closed, open, no results |
| **Keyboard hint** | Small mono keycap beside actions that have shortcuts | visible, hidden on touch |
| **Money, Trail, Stamp, Ruler, Reference** | Section 4 | per section |

---

## 6. Screen inventory and states

The generic states (loading, empty first use, empty filtered, error, success, partial, offline, permission denied, session expired, version conflict) apply to **every** screen and are defined once in section 6.1. The table lists each screen's own states and its one gesture.

### 6.1 Generic states

| State | Treatment |
| --- | --- |
| Loading | Ruled skeletons shaped like the final content. No layout shift. No spinner on page loads. |
| Empty, first use | Duotone icon, Display line, one action (for example "Import a statement") |
| Empty, filtered | "Nothing matches these filters." plus a "Clear filters" link |
| Error | Error state with correlation id and Retry. States what is safe. |
| Partial | A panel fails with an inline error state while the rest of the page works |
| Offline | A sticky strip "You are offline. What you see may be out of date. Changes are disabled." Mutating buttons disabled with a reason on focus |
| Permission denied | A Viewer sees read-only screens (no action buttons). A forbidden route shows a full 403 page naming the role required |
| Session expired | Redirect to sign-in with "Your session ended. Sign in to continue." and return to the same page |
| Version conflict | Conflict banner (section 5) |

### 6.2 Screens

| Screen | Route | Roles | Own states | Gesture |
| --- | --- | --- | --- | --- |
| Sign in | `/sign-in` | all | invalid credentials, rate limited, account deactivated, session-ended notice, demo account button (hosted demo only) | Login vignette: an 8-second loop following a ₦10,000 payment until it lands ₦150 short; static frame under reduced motion |
| **Today** | `/` | all | stale sync (warning strip), worker down (danger strip), no data yet, partial (ruler fails, chase list works), all clear ("Nothing to chase.") | Three rulers, then the chase list |
| Records | `/records` | all | tab per source, matched or unmatched per leg, voided hidden or shown, compact density | Trail column |
| Record detail | `/records/[id]` | all | unmatched, matched in some legs, voided (stamp), has open exception, long history | Large trail with stage amounts |
| Matches | `/matches` | all | active, reversed, "difference not zero" filter | Difference in double underline |
| Match detail | `/matches/[id]` | all | balanced, active with difference, reversed (stamp), pending approval (reserved), conflict | Expected, actual and difference as a statement with a double rule |
| Exceptions | `/exceptions` | all | views: open, mine, unassigned, overdue; inbox zero | Trail per row, oldest first |
| **Exception detail** | `/exceptions/[id]` | all (Analyst acts) | open, assigned, in progress, pending approval, resolved (stamp), conflict, record already matched, stale | The money trail (large, draws and stops at the break) |
| Manual match (sheet) | from an exception | Analyst | nothing selected, selection balanced, selection not balanced, reason missing, record just matched by someone else, submitting | Settle motion on success |
| Imports | `/imports` | Analyst | choose account, choose file, map columns, preview, confirm; wrong type, too large, duplicate file, parse errors, empty file | Ruled-line preview of the first rows |
| Import detail | `/imports/[id]` | Analyst | queued, processing (progress), completed, completed with errors, failed, voided (stamp); per-row results | Progress as a trail drawing across the batch |
| Events | `/events` | Analyst, Admin | received, processed, awaiting dependency, failed, ignored; parsed payload only | None (utility screen) |
| Ops | `/ops` | Admin | healthy, backlog, dead jobs present, worker down, sync failing, retry (audited) | Health strip at the top |
| Audit | `/audit` | all | filter by entity, actor, action, time, correlation id; very long result | Timeline entries with absolute time |
| Simulator | `/admin/simulator` | Admin | disabled (404), idle, running, finished, fault active | Scenario cards with a "run" that streams results to the Today trail |
| Users | `/admin/users` | Admin | create, change role, deactivate, last-admin guard | None |
| Accounts and rules | `/admin/accounts`, `/admin/rules` | Admin | read-only rule versions, activate a version | None |
| Account | `/account` | all | change password, sessions | None |
| 403, 404, error | system | all | named role required; not found with a search; unexpected error with reference | None |

---

## 7. Motion

All motion is CSS. No animation library.

| Token | Value |
| --- | --- |
| `--dur-fast` | 120ms |
| `--dur-base` | 200ms |
| `--dur-slow` | 360ms |
| `--ease-out` | `cubic-bezier(0.2, 0, 0, 1)` |
| `--ease-in` | `cubic-bezier(0.4, 0, 1, 1)` |

| Moment | What happens | Duration |
| --- | --- | --- |
| Trail draw (detail pages) | Links draw left to right, 180ms each, staggered by 120ms, stopping at the first break. Once per page view and not on back or forward navigation within the session | about 700ms total |
| Ruler grow (Today, first load) | Segments grow from 0 width | 360ms, ease-out |
| Settle (match applied) | The two amounts align (a 2px vertical settle) and the row's rule flashes accent | 200ms |
| Stamp press | Scale 1.06 to 1 with opacity, only right after the action | 160ms |
| Sheet open | Fade and 4px rise | 200ms |
| Receipt strip | Slide 8px and fade | 160ms in, 120ms out |
| Skeleton | Shimmer along the rules | 1.2s loop |
| Logo | Gap in the mark closes | 200ms once |

**Never animated:** table rows, numbers (no count-up), page transitions, hover colour changes beyond a 120ms colour transition.

**Reduced motion** (`prefers-reduced-motion: reduce`): every transform and draw becomes an immediate state or a 100ms opacity change. The trail is shown complete. Skeletons are static. Settle and stamp press do not run.

---

## 8. Voice and microcopy

Plain, exact, dry and humane. Sentence case. No exclamation marks. Never "Oops". Name the object. Say what changed and what did not. Buttons are verbs. Use "trail", "records", "exception", "reconcile" consistently.

| Situation | Copy |
| --- | --- |
| Today, all clear | "Nothing to chase." (muted: "Every exception is resolved. Last check 09:12 WAT.") |
| Exceptions, inbox zero | "Nothing to chase." / "New exceptions appear here as matching runs." |
| Records, first use | "No records yet." / "Import a statement or run a scenario to see your first trail." |
| Filtered, no results | "Nothing matches these filters." / [Clear filters] |
| Import, duplicate file | "This file was already imported on 02 Nov 2026, 09:12 WAT (IMP-0004)." / "Nothing was added." |
| Import, partial | "412 rows added, 3 rejected." / "The rejected rows are listed below with the reason." |
| Manual match, conflict | "One of these records was matched by someone else a moment ago." / "Your match was not applied." |
| Version conflict | "Changed by Bob at 09:41 WAT." / "Reload to see it. Your comment is kept." |
| Unreconcile confirm | "This will reverse MTH-0012, free 2 records and reopen EXC-0007." |
| Resolve, note required | "Say what you found. It becomes part of the record." |
| Generic error | "Something went wrong on our side." / "Nothing was changed. Reference c-91ab. Try again." |
| Records, the API did not answer | "Records could not be loaded." / "The service did not answer. Nothing was changed." |
| Records, not signed in | "You need to sign in to see records." / "Nothing was changed." (no Try again: it cannot help) |
| Records, list cut at the page size | "Showing the newest 50 records. Older records are not listed here yet." |
| Offline | "You are offline. What you see may be out of date." |
| Permission, viewer | "You can view this. Changing it needs the Analyst role." |
| Deactivated | "This account has been turned off. Ask an administrator." |
| Simulator off | (404 page, no mention of the feature) |
| Receipt strip | "Match MTH-0012 reversed." [View audit] |

---

## 9. Iconography: Phosphor

Package: `@phosphor-icons/react` (six weights: thin, light, regular, bold, fill, duotone). Server Components import from the package's `ssr` entry and do not inherit `IconContext`, so a single `<Icon name weight size>` wrapper sets size and weight explicitly and is the only place icons are imported. Add `@phosphor-icons/react` to `optimizePackageImports`. Version 2.1.10 exports each icon twice from the `ssr` entry: `BankIcon`, and a bare `Bank` that is marked deprecated. Always import the `...Icon` name. The concept map below uses the short names for readability. The `<Icon>` wrapper (`components/icons/Icon.tsx`) takes Parity's concept names (`theme-light`), not Phosphor's, and a lint rule rejects a Phosphor import anywhere else in `apps/web`. Add an icon by adding one line to the wrapper's registry.

**Weight roles**

| Weight | Used for |
| --- | --- |
| Regular | Navigation, neutral UI, table affordances |
| Bold | Primary actions |
| Fill | Status marks and trail-adjacent glyphs |
| Duotone | Empty states and anything at 48px or larger |
| Thin | The 96px hero icons in empty states only |

**Sizes:** 16 (inline), 20 (buttons, nav), 24 (headers), 48 and 96 (empty states). Icon-only controls exist only for close and copy and always carry an `aria-label`. Every other action has icon plus label.

**Concept map** (every name below was checked against the installed 2.1.10 `ssr` entry in T0.9, where each is imported as `<Name>Icon`):

| Concept | Icon | Concept | Icon |
| --- | --- | --- | --- |
| Records | Receipt | Matches | Link |
| Unreconcile | LinkBreak | Exceptions | WarningDiamond |
| Resolved | SealCheck | Internal | Storefront |
| Provider | CreditCard | Bank | Bank |
| Imports | UploadSimple, FileCsv | Events | WebhooksLogo |
| Jobs | Queue | Audit | ClockCounterClockwise |
| Simulator | Flask | Void | Prohibit |
| Stamp | Stamp | Offline | WifiSlash |
| Search | MagnifyingGlass | Settlement balance | Scales |
| Health | Pulse | Theme | SunDim, MoonStars |
| System theme | Desktop | Error | WarningCircle |
| Locked (sign-in or role needed) | LockKey | | |

**Custom icons** (built with the package's `IconBase`, drawn on its 256-unit grid, supplied in regular, bold and duotone): the Parity mark and a settlement slip. The trail is data-driven SVG, not an icon.

---

## 10. Accessibility

- **Contrast:** AA minimum for text (section 1.1), 3:1 for input borders and focus indicators.
- **Colour independence:** every status has a shape and a text label. Rulers use solid, hatch and outline.
- **Keyboard:** everything reachable and operable. Visible focus ring everywhere. Logical order. `⌘K` or `Ctrl+K` opens the palette. `?` lists shortcuts. Sheets trap focus and restore it on close.
- **Forms:** visible labels, errors linked with `aria-describedby`, a summary at the top on submit failure that moves focus.
- **Tables:** captions, `scope`, `aria-sort`, and a real link in the first cell so rows are not click-only.
- **Live regions:** import progress uses `aria-live="polite"` and updates at most every 2 seconds. Receipt strips use `role="status"`, and errors use `role="alert"`.
- **Trail and stamps:** the trail has a full-sentence accessible name. Stamps are `aria-hidden` and duplicated as text.
- **Motion:** respects `prefers-reduced-motion` (section 7).
- **Zoom and reflow:** usable at 200 percent and at 360px width without horizontal scrolling of the page body.
- **Language:** `lang="en-NG"` on `<html>`.
- **Automated:** axe checks in the Playwright suite on every screen's main states. Manual keyboard pass on each core flow.

---

## 11. The print brief

The exception detail page has a print stylesheet that produces a one-page **exception brief**: a statement-style document someone can attach to an email or hand to an auditor.

- Hides tabs, actions, and the theme toggle. Forces light colours and white paper.
- Header: `Parity · Exception brief` with the reference, the date and time in WAT, and who printed it.
- Body: the money trail (shape-only, so it survives greyscale), the evidence table, the timeline, and the resolution.
- Footer: "Prepared by ______ Reviewed by ______" lines and a page number.
- Avoids page breaks inside evidence rows and the trail.

---

## 12. Sleekness checklist

The six moments where this product feels polished or cheap. Check them in every slice review.

1. **The money trail on exception detail.** It draws and stops at the break. The difference sits under a double rule. Figures are aligned.
2. **The trail column in lists.** A scan down Records or Exceptions shows broken trails instantly. Glyphs are crisp at 8px.
3. **The three rulers on Today.** Widths are honest, hatch is crisp, the numbers underneath align.
4. **The consequence sheet.** Unreconcile and void say exactly what will change before they do it.
5. **The login vignette.** It explains the product in 8 seconds and is calm, not busy.
6. **The print brief.** It looks like a statement a finance person would sign.

Cheap tells to hunt down before every demo:

- ₦ renders in the intended font (check the glyph test page).
- Kobo digits are dimmed, every figure is right-aligned, and columns do not jump while loading.
- The focus ring is visible on every control.
- No soft shadows, no rainbow pills, no default component-library look anywhere.
- Icons use consistent weights and sizes.
- No exclamation marks, no "Oops", no empty-state stock art.
- Dark mode and 360px have both been looked at, not assumed.

---

## 13. Open items to verify while building

| Item | When |
| --- | --- |
| ₦ renders correctly in all three families on your target browsers, with `latin-ext` loaded | Slice S0, glyph page |
| Tailwind v4 `@theme inline` with attribute-switched variables behaves as specified | Slice S0. Compiled output checked in T0.9; the visual switch in a browser is part of T0.9's manual check |
| Base UI components used (dialog, popover, menu, select, tooltip) exist at the installed version with the needed props | Slice S1 |
| Phosphor icon names in the concept map, and the export naming of the installed version | Done in T0.9: all names exist as `...Icon` exports; the bare names are deprecated |
| Fraunces axes and optical-size behaviour through the Next.js font loader | T0.9 confirmed the loader accepts `opsz` and builds the request URL. That the font arrives and the optical size shows is checked in the browser |
| Trail derivation is fast enough for a page of 50 records | Slice S2 |
| Reduced-motion handling in the login vignette and trail draw | Slice S13 |
