# ADR 0002: Postgres dev stack and login roles

Status: Accepted, 3 Dec 2026 (task T0.2)

## Context

DATA_MODEL.md 4.1 (migration 0001) creates four `NOLOGIN` group roles and says real environments
add LOGIN roles that inherit from them, with passwords supplied by infrastructure. BUILD_PLAN T0.3
needs a script that connects as the API role, and a separate migration connection for the owner
role. Nothing can connect as a `NOLOGIN` role, so something has to create login roles.

## Decisions

1. **Migration 0001 is copied unchanged** to `infra/postgres/init/01-roles-and-extensions.sql`.
   A test compares it with the code block in DATA_MODEL.md, so the two cannot drift apart.
2. **Four dev login roles**, created by `infra/postgres/init/02-dev-login-roles.sh`:
   `recon_api_login`, `recon_worker_login`, `recon_readonly_login`, `recon_owner_login`. Each is a
   member of exactly one group role. Passwords come from `.env` (placeholders in `.env.example`)
   and reach SQL through psql variables, never by building the statement in shell.
3. **Migrations log in as `recon_owner_login` and run `SET ROLE recon_owner`** before creating
   objects. Without it the objects belong to the login role, and the `ALTER DEFAULT PRIVILEGES
   FOR ROLE recon_owner` rules in 0001 would not apply. `pnpm db:verify` checks this pattern.
   T0.4 decides how Prisma migrations apply it.
4. **Health is checked over TCP** (`pg_isready -h 127.0.0.1`). While the image initialises a
   fresh volume it runs a temporary server that listens on the unix socket only, so a socket
   check reports ready before the init scripts have finished.
5. **The database listens on 127.0.0.1 only** (`DB_PORT` overrides the host port).
6. **Compose refuses to start with a blank password** (`${VAR:?message}`).
7. **`.gitattributes` forces LF** for `.sh` and `.sql`. CRLF from a Windows checkout breaks
   scripts that run inside the Linux container.

## Consequences

- Init scripts run once, on an empty volume. After changing them: `docker compose down -v`.
- Changing a password in `.env` does not change an existing role. Use `ALTER ROLE` or reset the
  volume.
- These login roles and passwords are for local development. Production creates its own login
  roles through its own infrastructure and does not use `02-dev-login-roles.sh`.
- Verified on PostgreSQL 17 in Compose, 29/29 (4 Dec 2026), and on PostgreSQL 16.
