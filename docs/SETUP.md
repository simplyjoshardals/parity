# Setup

## Prerequisites

- Node 24 or newer (`nvm use` reads `.nvmrc`).
- pnpm 12.26.0. With Corepack: `corepack enable`. Otherwise `npm install -g pnpm@12.26.0`.

## First run

```bash
pnpm install    # also runs `prisma generate`, which downloads Prisma's engine on first use (needs internet)
pnpm -r typecheck
pnpm lint
pnpm test
```

## Commands

| Command             | What it does                                                                |
| ------------------- | --------------------------------------------------------------------------- |
| `pnpm -r typecheck` | `tsc --noEmit` in every workspace                                           |
| `pnpm lint`         | ESLint across the repo, including the import boundary rules                 |
| `pnpm test`         | Vitest: the boundary-rule tests in `tools/lint` and the `packages/db` tests |
| `pnpm format`       | Prettier, write mode (`pnpm format:check` is the read-only check)           |
| `pnpm db:verify`    | Role and privilege checks inside the running database container            |
| `pnpm db:generate`  | Regenerate the Prisma client (run it after changing the schema)             |
| `pnpm db:check`     | Connect through Prisma with both URLs and check what each login may do      |

## Database (Postgres in Compose)

```bash
cp .env.example .env        # dev-only placeholder passwords; edit if you like
docker compose up db        # first start runs the init scripts, then reports healthy
pnpm db:verify              # in a second terminal: 29 checks against the running database
```

The database listens on `127.0.0.1:5432`. If a local Postgres already uses that port, set
`DB_PORT` in `.env`. Init scripts run only on an empty volume, so after editing anything in
`infra/postgres/init/` run `docker compose down -v` first (this deletes the data).

Roles: the four group roles from migration 0001 (`recon_owner`, `recon_api`, `recon_worker`,
`recon_readonly`) cannot log in. Applications connect as the dev login roles `recon_api_login`,
`recon_worker_login`, `recon_readonly_login` and `recon_owner_login`. Migrations use the owner
login and run `SET ROLE recon_owner` first. See `docs/adr/0002-postgres-dev-stack.md`.

On Windows, keep Git's line endings as the repo sets them (`.gitattributes` forces LF for `.sh`
and `.sql`). CRLF in those files breaks the init script inside the container.

## Prisma

`.env` needs two connection URLs. If you created `.env` before T0.3, add the `DATABASE_URL` and
`MIGRATION_DATABASE_URL` lines from `.env.example` to it. Keep each URL's password equal to its
`RECON_*_PASSWORD`, and its port equal to `DB_PORT`.

```bash
pnpm install        # generates the client into packages/db/src/generated/prisma (gitignored)
pnpm db:check       # with the database up; expect: RESULT: 9 passed, 0 failed
```

- `DATABASE_URL` is what the app uses (`recon_api_login`). `MIGRATION_DATABASE_URL` is what the
  Prisma CLI uses (`recon_owner_login`). They must use different logins; `db:check` and the
  environment validator both refuse otherwise.
- The first Prisma command downloads Prisma's engine binary, so it needs internet access.
- The generated client is build output. If it goes missing or the schema changes, run
  `pnpm db:generate`.
- `pnpm db:check` prints "`../../.env` not found" when there is no `.env`. Harmless.

See `docs/adr/0003-prisma-setup.md` for why.

## Layout

`apps/web`, `apps/api`, `apps/worker`, `packages/{contracts,domain,application,db}` and
`tools/lint`, plus `infra/postgres` for the database scripts. `packages/db` holds the Prisma schema
and config, the client factory and the connection check. Shared tool versions live in the `catalog:` block of `pnpm-workspace.yaml`.
See `docs/adr/0001-monorepo-tooling.md` for why.

## Import boundaries

`apps/web` may import only `@parity/contracts`. `domain` imports no other workspace package.
`packages/*` never import `apps/*`. A broken rule fails `pnpm lint` with a message that names
the rule in ARCHITECTURE.md.
