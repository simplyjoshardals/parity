# Setup

## Prerequisites

- Node 24 or newer (`nvm use` reads `.nvmrc`).
- pnpm 12.26.0. With Corepack: `corepack enable`. Otherwise `npm install -g pnpm@12.26.0`.

## First run

```bash
pnpm install
pnpm -r typecheck
pnpm lint
pnpm test
```

## Commands

| Command             | What it does                                                       |
| ------------------- | ------------------------------------------------------------------ |
| `pnpm -r typecheck` | `tsc --noEmit` in every workspace                                  |
| `pnpm lint`         | ESLint across the repo, including the import boundary rules        |
| `pnpm test`         | Vitest. Today it runs the boundary-rule tests in `tools/lint`      |
| `pnpm format`       | Prettier, write mode (`pnpm format:check` is the read-only check)  |

## Layout

`apps/web`, `apps/api`, `apps/worker`, `packages/{contracts,domain,application,db}` and
`tools/lint`. Shared tool versions live in the `catalog:` block of `pnpm-workspace.yaml`.
See `docs/adr/0001-monorepo-tooling.md` for why.

## Import boundaries

`apps/web` may import only `@parity/contracts`. `domain` imports no other workspace package.
`packages/*` never import `apps/*`. A broken rule fails `pnpm lint` with a message that names
the rule in ARCHITECTURE.md.
