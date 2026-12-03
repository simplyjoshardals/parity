# ADR 0001: Monorepo tooling and boundary enforcement

Status: Accepted, 3 Dec 2026 (task T0.1)

## Context

T0.1 sets up the workspace every later task builds on. ARCHITECTURE.md section 3 asks for ESM
everywhere and two import rules: `domain` imports nothing from other packages (rule 1), and
`apps/web` imports only `packages/contracts` (rule 5). These rules must fail a build, not live in
a document.

## Decisions

1. **pnpm 12.26.0 workspaces** (`apps/*`, `packages/*`, `tools/*`). Every shared tool version lives
   once in the `catalog:` block of `pnpm-workspace.yaml`, as an exact version. Node 24 or newer
   (`.nvmrc`, `engines`, `engine-strict`).
2. **TypeScript 6.0.3, not 7.0.2.** npm's `latest` is 7.0.2, but `typescript-eslint` 8.74.0
   declares support for TypeScript `>=4.8.4 <6.1.0`. Revisit when typescript-eslint supports 7.
3. **ESM with `module: NodeNext`.** It surfaces ESM and CommonJS mismatches at typecheck time,
   which ARCHITECTURE.md calls the most common monorepo time sink. `apps/web` will override the
   module settings in T0.9 if Next requires it.
4. **`types: []` in the base tsconfig.** Only packages that need Node add `"types": ["node"]`.
   `domain`, `contracts` and `web` therefore cannot reach `process`, `fs` and similar by accident.
5. **Boundaries are ESLint `no-restricted-imports` plus `no-restricted-syntax`** (the second one
   covers dynamic `import()`, which the first ignores). No plugin. Rules block both the package
   name and a relative path that spells `packages/` or `apps/`.
6. **The rules are tested.** `tools/lint/boundaries.test.ts` lints virtual files against the real
   config. It also checks that `apps/web/package.json` lists no `@parity/*` package except
   `contracts`. `tools/lint` is a workspace package so `pnpm -r typecheck` covers it.
7. **Prettier ignores `*.md`** so it does not rewrite the tables in the design docs.
8. **Supply-chain guard stays on.** pnpm 12 rejects releases younger than its
   `minimumReleaseAge`. Prettier 3.10.2 (published 3 Dec 2026) failed it, so Prettier is pinned
   to 3.10.1. Do not add `minimumReleaseAgeExclude` entries to get around the guard; pin an older
   version.

## Consequences

- Adding an app means adding its package name to the `apps` list in `eslint.config.mjs`, so
  packages stay barred from importing it.
- **Known limit:** the import rules compare text, they do not resolve paths. A relative import is
  caught when it spells `packages/` or `apps/` (`../../../packages/db`). One that climbs out of a
  folder without naming the target (`../../api` from inside `apps/web`) is not caught. If that
  ever matters, add a path-resolving rule such as `import-x/no-restricted-paths`.
- Not yet verified on Node 24: the checks were run on Node 22.23 with `engine-strict` off.
