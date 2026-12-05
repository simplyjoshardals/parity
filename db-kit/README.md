# db-kit

Executable companion to DATA_MODEL.md. One command rebuilds a scratch database, loads the seed and runs 84 checks.

**WARNING:** `run_all.sh` DROPS and recreates a database named `recon`. Use a throwaway PostgreSQL, never one you care about.

## Option A: Docker (recommended, works on Windows, Mac and Linux)

Run these from the folder that contains `db-kit/` (unzip the download first).

```bash
# 1. start a throwaway PostgreSQL 17
docker run -d --name recon-pg -e POSTGRES_PASSWORD=postgres postgres:17

# 2. wait a few seconds, then copy the kit in
docker cp db-kit recon-pg:/db-kit

# 3. run everything inside the container
docker exec -e PGUSER=postgres recon-pg bash /db-kit/test/run_all.sh

# 4. clean up when finished
docker rm -f recon-pg
```

Success ends with `RESULT: 84 passed, 0 failed`. Anything that fails prints `FAIL`, the test name and the database error.

On Windows use PowerShell or Git Bash for the commands above. If `docker cp` complains about the path, run the commands from inside the folder that holds `db-kit`.

## Option B: PostgreSQL installed on your machine

You need `psql` and a **superuser** account.

```bash
export PGHOST=localhost PGPORT=5432 PGUSER=postgres PGPASSWORD=yourpassword
bash db-kit/test/run_all.sh
```

(On Windows PowerShell set the variables with `$env:PGUSER="postgres"` and so on, and run the script from Git Bash or WSL.)

## What is in here

- `migrations/0001..0013_*.sql`: the schema, in order. 0001 needs a superuser. The rest run as the `recon_owner` role (the scripts switch to it).
- `migrations/seed_dev.sql`: the 29-record demo dataset.
- `test/00_stub_auth.sql`: stands in for the Better Auth tables. **Test only. Do not ship it.**
- `test/apply.sh`: drops and recreates `recon` and applies every migration.
- `test/run_tests.sh`: the 84 checks (privileges, row level security, append-only audit, constraints, a 20-writer race).
- `test/run_all.sh`: runs the three steps above in order.

## Tested on

PostgreSQL 16.15 with the `postgres` OS user (plain `psql`). The Docker route uses PostgreSQL 17, which I have not run, so a first successful run there also closes one of the open items in DATA_MODEL.md section 10.

## Local changes in this repository

- `test/run_tests.sh` takes its database name from `SUITE_DB` (default `recon`, so `run_all.sh`
  behaves as before). It is otherwise unchanged. `pnpm db:suite` uses this to run the checks on a
  scratch database built by Prisma migrations.
- The first successful run on PostgreSQL 17 happened on 4 Dec 2026 (84 of 84, through Prisma).
- See `docs/adr/0004-prisma-migrations-and-drift.md` and `docs/prisma-drift.md`.

