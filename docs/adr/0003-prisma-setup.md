# ADR 0003: Prisma 7 setup

Status: Accepted, 4 Dec 2026 (task T0.3)

## Context

Prisma 7 changed how a project is wired: the connection URL moved out of the schema into
`prisma.config.ts`, the client must be generated into a folder you choose, the database is reached
through a driver adapter, and nothing reads `.env` for you. On 4 Dec 2026 npm's `prisma` tag
resolved to a Prisma 8 release candidate (8.0.0-rc.39) while `@prisma/client` and
`@prisma/adapter-pg` still resolved to 7.10.1, and `@prisma/client` declares its peer dependency on
`prisma` as `*`. pnpm 12 also refuses to install until install scripts are allowed or denied on
purpose. Better Auth and pg-boss both need Prisma 7 (ARCHITECTURE.md 3.5).

## Decisions

1. **Exact pins, in the catalog:** `prisma`, `@prisma/client` and `@prisma/adapter-pg` at 7.10.1.
   `tsx` 4.23.15 runs scripts.
2. **Install scripts denied** (`allowBuilds: false`) for `prisma`, `@prisma/engines` and `esbuild`.
   The Prisma CLI fetches its engine binary on first use instead. Revisit for Docker images (T0.5
   and later).
3. **The generated client is build output.** It goes to `packages/db/src/generated/prisma`, is
   gitignored, and `packages/db` runs `prisma generate` in `postinstall`, so a fresh clone works.
   After changing the schema, run `pnpm db:generate`. The default `.js` import style in the
   generated code works with NodeNext and tsx.
4. **Two URLs, two logins.** The Prisma CLI reads `MIGRATION_DATABASE_URL` (the owner login,
   `recon_owner_login`) through `prisma.config.ts`. The running app passes `DATABASE_URL` (the API
   login, `recon_api_login`) to the pg adapter in `src/client.ts`. The app never receives owner
   credentials, and `parseDatabaseEnv` refuses configs where both URLs use the same login.
5. **`prisma.config.ts` reads `process.env[...] ?? ""`, not `env(...)`.** `env()` throws when the
   variable is unset, which would break `prisma generate` (and therefore `pnpm install`) on any
   machine without a `.env`. An empty URL only fails commands that really connect.
6. **`.env` is loaded by Node itself** (`process.loadEnvFile`, and `tsx --env-file-if-exists` for
   scripts), not by `dotenv`. Variables already set in the shell win. A missing `.env` is fine.
7. **Database errors become typed results:** `bad_credentials`, `unreachable`, `database_missing`,
   `permission_denied` or `unknown`, read from Prisma's `P2010` wrapper
   (`meta.driverAdapterError.cause`). Messages are one line and passwords are redacted. The shapes
   were captured from Prisma 7.10.1, and the tests hold them, so a Prisma upgrade that changes them
   fails a test.
8. **`pnpm db:check` proves least privilege** with group-role names, so it also holds for
   production logins: the runtime login is a member of `recon_api`, not of `recon_owner`, not a
   superuser, and cannot create tables; the migration login is a member of `recon_owner` and
   `SET ROLE recon_owner` works.

## Consequences

- Not yet verified: `prisma migrate` and `prisma db pull` against these roles. They need the engine
  binary, which could not be downloaded where this was built. T0.4 covers them.
- **Heads-up for T0.4:** `prisma migrate dev` needs a shadow database, which means `CREATE
  DATABASE`, and `recon_owner_login` is `NOCREATEDB`. Use `migrate deploy` and `migrate diff`, or
  add a dev-only role for shadow databases. Migrations must also run `SET ROLE recon_owner` first
  (ADR 0002) so new objects belong to `recon_owner`.
- An existing `.env` from T0.2 needs the two new URL lines from `.env.example`.
- The pg adapter's connection pool is left at its default. The API and pg-boss each hold a pool, so
  budget both when the API arrives.
- `pnpm db:check` prints a harmless "`../../.env` not found" note when there is no `.env`.
