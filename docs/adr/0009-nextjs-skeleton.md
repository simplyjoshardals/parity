# ADR 0009: Next.js skeleton with tokens (T0.9)

Status: Accepted, 7 Dec 2026 (task T0.9)

## Context

BUILD_PLAN T0.9 asks for the web app's foundation: Next.js 16, Tailwind v4 with the DESIGN.md
tokens, the three fonts with `latin-ext`, the theme cookie with a no-flash script, and the `<Icon>`
wrapper over Phosphor. Building it showed that some lines of DESIGN.md and FRONTEND_ARCHITECTURE.md
could not be followed as written, and left a few choices open. Both docs are updated in the same
change.

## Decisions

1. **Next.js 16.4.6, exact.** 16.5.0 was four days old, inside the supply-chain release-age guard
   (ADR 0001). Versions live once in the pnpm catalog. Three testing packages and `jsdom` were added
   for component tests; `user-event` is pinned one release back for the same reason.
2. **The web tsconfig overrides the base for Next.** `moduleResolution: bundler`, DOM libs,
   `jsx: react-jsx`, the `next` plugin, and `types: ["node"]`. ADR 0001 point 4 allows Node types for
   packages that need them, and Next's server code reads `process.env`. The `typecheck` script runs
   `next typegen` first so a clean CI checkout has `next-env.d.ts`, which is git-ignored and ignored by
   ESLint (its triple-slash references fail the recommended rules) and Prettier.
3. **Font options are literals.** DESIGN.md showed a shared `subsets` constant. next/font rejects it
   ("Unexpected key"), so each call repeats `subsets: ["latin", "latin-ext"]`. Fraunces also loads
   its `opsz` axis. All three families are variable, so no weights are listed. The generated Google
   Fonts requests were checked; the downloads themselves need internet and are checked in a browser.
4. **Theme.** A static blocking `public/theme-init.js` rather than an inline script, so a strict CSP
   stays possible (the nonce strategy is still open for S1). The server renders `data-theme` only for
   `light` and `dark`; for `system` or no cookie it renders none and the script decides before first
   paint. `suppressHydrationWarning` is on `<html>` only. The cookie is written by the client
   (`Path=/`, one year, `SameSite=Lax`) and read in the root layout, which makes routes dynamic;
   accepted, since pages forward the session cookie anyway. The script cannot import the theme module,
   so `test/theme-init.test.ts` runs the real file against it.
5. **A theme control, because DESIGN.md had none.** Three native radios in a fieldset ("Theme"),
   drawn as a segmented control (Light, Dark, System). Native radios give keyboard and group
   semantics for free, and Base UI is not installed until S1. It follows the operating system while
   System is selected. Added to DESIGN.md section 5, with a `Desktop` icon for System in section 9.
6. **Only tokens exist.** The `@theme` block resets Tailwind's colours, shadows and radii, so the
   classes DESIGN.md bans do not compile (checked against the compiled output). The default font
   families are written out in full because `var(--font-ui)` is not emitted under `@theme inline`;
   otherwise Tailwind's base styles used the system stack.
7. **One icon door.** `components/icons/Icon.tsx` is the only file that imports Phosphor, enforced
   by a lint rule with tests in `tools/lint/boundaries.test.ts`. Version 2.1.10 marks the bare names
   (`MoonStars`) deprecated, so the wrapper imports the `...Icon` names (`MoonStarsIcon`). All
   concept-map names in DESIGN.md section 9 exist as `...Icon` exports. The wrapper registers only the icons in use.
8. **Hooks lint for the web app only.** `eslint-plugin-react-hooks` applies to `apps/web` `.ts` and
   `.tsx`. `eslint-config-next` was not added.
9. **No `@/` alias.** Imports are relative, which keeps the boundary rules simple and root-level
   Vitest working without a per-package config.

## Consequences and not covered

- Not verified here: that the fonts download and render, that there is no flash in a real browser,
  and a production `next build` with the real fonts (the build passed with the fonts stubbed).
- CI does not run `next build`; a font misconfiguration would not fail CI. Worth adding when the
  web app is deployed (T0b).
- `@parity/contracts` exports TypeScript source with `.js` import specifiers. T0.11 will be the first
  import from the web app and may need `transpilePackages` and `.js` to `.ts` resolution.
  Settled in T0.11 (ADR 0011): the specifiers are now `.ts`, and no Next setting is needed.
- The page at `/` is a placeholder with swatches, a type specimen and the theme control.
