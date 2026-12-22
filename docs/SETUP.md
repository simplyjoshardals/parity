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
| `pnpm test`         | Vitest: every package's and spike's tests and the boundary rules in `tools/lint` |
| `pnpm format`       | Prettier, write mode (`pnpm format:check` is the read-only check)           |
| `pnpm db:verify`    | Role and privilege checks inside the running database container            |
| `pnpm db:generate`  | Regenerate the Prisma client (run it after changing the schema)             |
| `pnpm db:check`     | Connect through Prisma with both URLs and check what each login may do      |
| `pnpm db:migrate`   | Apply the Prisma migrations to the dev database (`prisma migrate deploy`)   |
| `pnpm db:suite`     | Build a scratch database with Prisma and run the 84 db-kit checks on it     |
| `pnpm test:db`      | Run the `*.db.test.ts` tests on the seeded scratch database                 |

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

## Schema and the db-kit suite

The schema is 13 Prisma migration folders in `packages/db/prisma/migrations`, each holding a
db-kit SQL file unchanged. `pnpm db:migrate` applies them to the dev database.

`pnpm db:suite` proves the Prisma-built schema is right. It drops and recreates a separate scratch
database called `recon_suite` (never the dev database), applies migration 0001, runs
`prisma migrate deploy`, loads the seed and runs the 84 checks. A passing run ends with `PASS`.

- `pnpm db:suite --build-only` stops after the seed. `--tests-only` runs the checks on the existing
  scratch database. The checks insert fixtures, so a fresh build can be tested once.
- `pnpm db:suite --mutate <name>` applies one named schema change to the scratch database, and
  `pnpm db:suite --prisma <args>` runs the Prisma CLI against it. Both exist for the drift
  experiments in `docs/prisma-drift.md`.
- `packages/db/prisma/schema.prisma` has all 26 models, written by `prisma db pull` plus **one hand
  edit**. Running `db pull` again overwrites the file and breaks validation until the edit is
  redone, so see `docs/prisma-drift.md` first. A test fails if the edit is lost.
- If VS Code says "Your Prisma schema file contains a datasource URL, which is not supported in
  Prisma 7", ignore it and do not press the button to pin the workspace to Prisma 6. The schema
  has no URL; Prisma 7 reads it from `prisma.config.ts`.
- Never run `prisma migrate dev` or `prisma db push` here. `migrate dev` stops by itself (the owner
  login cannot create a shadow database); `db push` does not, so do not run it. Never edit a
  migration that has been applied: Prisma will not notice, so add a new one. They need a shadow database or would
  rewrite the schema, and the migrations are hand-made SQL.

## API (Fastify)

```bash
docker compose up -d --wait db           # /readyz needs the database
pnpm --filter @parity/api dev            # http://127.0.0.1:4000, restarts on save
curl.exe -i http://127.0.0.1:4000/healthz    # on Linux or macOS: curl -i
curl.exe -i http://127.0.0.1:4000/readyz
curl.exe -i http://127.0.0.1:4000/nope
```

In PowerShell `curl` is an alias for another command, so type `curl.exe`.

| Variable       | Default     | Meaning                                                                |
| -------------- | ----------- | ---------------------------------------------------------------------- |
| `DATABASE_URL` | none        | Required. The API login (`recon_api_login`). The API never needs the owner login. |
| `HOST`         | `127.0.0.1` | Only this machine can connect. A container will set `0.0.0.0`.         |
| `PORT`         | `4000`      | 1 to 65535.                                                            |
| `LOG_LEVEL`    | `info`      | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`.        |
| `NODE_ENV`     | `development` | `development`, `test` or `production`.                               |
| `ALLOW_UNAUTHENTICATED_DEV` | `false` | TEMPORARY (T0.8). Exactly `true` opens `/api/v1` with no sign-in. See below. |

- A bad or missing variable stops the start with one line per problem, and no password in it.
- `/healthz` says the process is alive. `/readyz` also checks the database and answers 503
  `SERVICE_UNAVAILABLE` when it cannot. Both sit outside `/api/v1`, and the proxy does not route them.
- Every response carries `X-Correlation-Id`. Send your own (letters, digits, `.`, `_`, `-`, up to
  64 characters) or the API makes one. Errors are `application/problem+json` with a `code`.
- Logs are JSON lines, one per event, each with `correlationId`. Probe requests are not logged.
- The tests (`apps/api/test`) use `inject()`: no port, no database. `pnpm test` runs them. The tests
  that need a real database end in `.db.test.ts` and skip themselves; `pnpm test:db` runs them (below).
- ADRs: `docs/adr/0006-fastify-skeleton.md`, `0007-contracts-package.md`, `0008-records-list-endpoint.md`.

### Records endpoint and the development flag (T0.8)

`GET /api/v1/records?limit=50&cursor=...` lists records newest first, 50 by default and 100 at most.
Each response has `items` and `nextCursor`, which is `null` on the last page. Money is a string
(`"minor": "970000"`), never a number. There are no filters and no `trail` yet, and any other
parameter is refused with 422.

There is no sign-in yet, so **every `/api/v1` route answers 401 unless `ALLOW_UNAUTHENTICATED_DEV` is
exactly `true`**. With it on, anyone who can reach the port can read, the API logs a warning at startup
and on every request, and it refuses to start if `NODE_ENV` is `production`. Leave it off unless you are
developing on this machine. Real sign-in (T1.x) removes the flag.

The 29 seeded records exist only in the scratch database `recon_suite`, not in `recon`. To see them,
point the API at it. In PowerShell, from the repo root:

```powershell
docker compose up -d --wait db
pnpm db:suite --build-only                  # builds and seeds recon_suite
# Your DATABASE_URL from .env, with the database name changed from recon to recon_suite:
$env:DATABASE_URL = "postgresql://recon_api_login:<password from .env>@127.0.0.1:5432/recon_suite"
$env:ALLOW_UNAUTHENTICATED_DEV = "true"
pnpm --filter @parity/api start
curl.exe -i "http://127.0.0.1:4000/api/v1/records?limit=3"
# when you are done, in the same window:
Remove-Item Env:DATABASE_URL, Env:ALLOW_UNAUTHENTICATED_DEV
```

Variables already set in the window win over `.env`, which is why this works without editing the file.

`pnpm test:db` runs the database tests against `recon_suite` as the API's own login (and, for the
worker tests, as the worker's: it needs `WORKER_DATABASE_URL` in `.env` and stops if it is missing),
so build it first (`pnpm db:suite --build-only`). They only read, or write inside a transaction that
is rolled back, except the worker heartbeat tests, which commit rows under unique ids and delete them
again, so the seed is left as it was. CI runs them after the drift check and before the 84 checks.

## Worker (T0.15)

```bash
docker compose up -d --wait db
pnpm --filter @parity/worker start       # writes a heartbeat every 10 seconds; Ctrl+C stops it
```

| Variable              | Default | Meaning                                                                    |
| --------------------- | ------- | -------------------------------------------------------------------------- |
| `WORKER_DATABASE_URL` | none    | Required. The worker login (`recon_worker_login`). Not `DATABASE_URL`: that is the API's login, which may only read `worker_heartbeat`. |
| `LOG_LEVEL`           | `info`  | The same variable and values as the API.                                   |

- Look at the heartbeat, twice, more than 10 seconds apart: `last_seen_at` moves and `started_at` does not.
  `docker compose exec db psql -U postgres -d recon -c "select worker_id, started_at, last_seen_at, details from worker_heartbeat"`
- The first heartbeat must work. With a wrong password, a wrong login or the database stopped, the
  worker logs one line with the reason (no password in it) and exits 1. Later failures are logged and
  retried every 10 seconds, and it logs when they stop.
- SIGTERM and SIGINT (Ctrl+C) stop it: it deletes its own row, so the API would show the worker as
  down at once, and exits 0 within 5 seconds. A worker that crashes leaves its row, and the API shows
  it as down after 30 seconds without a heartbeat.
- Node cannot deliver SIGTERM on Windows, so `apps/worker/test/shutdown.db.test.ts` skips there and
  runs in CI. Ctrl+C takes the same shutdown path.
- The worker has no HTTP port yet, so no `/healthz`. The tests (`apps/worker/test`) need no database
  except `shutdown.db.test.ts`; `pnpm test` runs the rest.
- ADR: `docs/adr/0015-worker-heartbeat.md`.

## Spike 3 (T0b.1 to T0b.6)

```bash
pnpm install                                   # commit the lockfile change (3A to 3D all add to it)
pnpm --filter @parity/spike-3 typecheck
pnpm exec vitest run spikes/spike-3-fastify    # no database, no Docker: the database, stack and proxy tests skip themselves (3B, 3D, 3F)
```

- Spike 3A (raw-body HMAC for Paystack webhooks) lives in `spikes/spike-3-fastify`. Its tests use
  `inject()` and sign every delivery themselves with fake secrets: nothing in 3A is a real Paystack
  capture and none of its tests reads an environment variable. The real captures are 3F (below).
- `pnpm test` at the root runs the same tests, so CI covers the spike with no workflow change.
- What was proven, what was not, and the versions: `spikes/spike-3-fastify/RESULT.md`.
- ADR: `docs/adr/0016-spike-3-fastify.md`.

### 3B: Better Auth against a real database (T0b.2)

The 3B tests run Better Auth through the real Prisma 7 adapter, so they need a database. It is a
throwaway one, `recon_spike3`, and not the dev database: the tests drop and recreate the four auth
tables, and `src/env.ts` refuses any URL whose database is not `recon_spike3`.

```bash
docker compose up -d --wait db
docker compose exec db psql -U postgres -c "CREATE DATABASE recon_spike3"   # once
# In .env, uncomment SPIKE_3_DATABASE_URL (see .env.example), then:
pnpm install                                   # also generates the spike's own Prisma client
pnpm --filter @parity/spike-3 test:db          # 67 tests in seven files, run one file at a time; they skip when the variable is unset
# The tests leave the tables in place. Check prisma/schema.prisma against them:
pnpm --filter @parity/spike-3 exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code
```

- Since 3C the tables are built by the project's own migrations (the placeholder, 0003 and
  `20261204000140_auth_real_tables`), not by a hand-written `sql/schema.sql`, which was removed. Exit code 0
  from `migrate diff` means `prisma/schema.prisma` matches the tables those migrations make. Exit code 2
  means they differ: read the output before changing either one.
- `prisma/schema.prisma` is Better Auth's generated schema with three deliberate differences (3C):
  `timestamptz`, `DEFAULT now()` on `updatedAt`, no `ON DELETE CASCADE`, and lowercase model names. To
  compare it with the generator's own output (the version must match `better-auth` in the catalog),
  print that to a scratch file and diff by hand, and never overwrite the committed one:
  `cd spikes/spike-3-fastify && cp prisma/schema.prisma /tmp/gen.prisma && pnpm dlx auth@1.7.30 generate --config src/auth-cli-config.ts --output /tmp/gen.prisma -y`.
  The generator package is `auth`. The older `@better-auth/cli` is still on the 1.4 line.
- The seven database files share one database and each drops and rebuilds the four auth tables, so
  `test:db` runs them one file at a time (`--no-file-parallelism`). Run in parallel they fail with
  `42P01`, `42P07` and `23505`. The root `pnpm test` does not read `.env`, so it skips them; do not
  export `SPIKE_3_DATABASE_URL` in your shell before running it.
- The database tests are not part of CI: the `database` job runs only the `packages/db` tests.

### 3C: roles, base path, rate limit (T0b.3)

3C adds `@fastify/rate-limit` (a catalog pin) and a migration, so it touches `packages/db`.

```bash
pnpm install                                   # new dependency; regenerates both Prisma clients; commit pnpm-lock.yaml
pnpm typecheck
pnpm test                                      # includes the new migration checks in packages/db
pnpm --filter @parity/spike-3 test:db          # 67 tests; needs recon_spike3 as above
docker compose up -d --wait db
pnpm db:migrate                                # applies 20261204000140_auth_real_tables to the dev database
pnpm --filter @parity/db exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code
pnpm db:suite                                  # must still report 84 passed
```

- `pnpm db:migrate` is the only command that changes a database you keep. The migration only adds
  columns and indexes (with defaults, so existing rows are filled), and it is safe to run on a dev
  database that already holds users.
- `migrate diff` must exit 0 (No difference detected). If it prints changes for `session`, `account` or
  `verification`, send me the output.
- Better Auth's own rate limiter is off (`createAuth` sets it); the limit on `/api/auth/*` is
  `@fastify/rate-limit` (`src/rate-limit.ts`, 5 strict and 60 relaxed per minute per address, placeholders).
- What was proven, what was not, and the measured behaviour: `spikes/spike-3-fastify/RESULT.md` (3C).

### 3D: single origin and Next forwarding (T0b.4)

3D puts Caddy in front of the spike API and a small Next page, and checks scenarios 4 and 5 through it.
It adds a workspace package (`spikes/spike-3-next`) and the `tsx` dev dependency, so run `pnpm install` and
commit `pnpm-lock.yaml`. It needs the 3B database and uses ports 4100 (API), 3100 (Next) and 8081 (Caddy), so
your normal dev stack can stay up.

```bash
pnpm install
pnpm typecheck                                 # also runs `next typegen` for spike-3-next
pnpm test                                      # 76 more tests; no database, no Docker
# In .env, uncomment SPIKE_3D_AUTH_SECRET (and SPIKE_3D_STACK_URL), see .env.example. SPIKE_3_DATABASE_URL is from 3B.
docker compose up -d --wait db
pnpm --filter @parity/spike-3 test:db          # 67 tests; the 4 new ones are stack-app.db.test.ts
pnpm --filter @parity/spike-3 stack:prepare    # DROPS and rebuilds the four auth tables in recon_spike3
```

Then start the stack (three terminals) and run the test (a fourth):

```bash
pnpm --filter @parity/spike-3 stack:serve      # terminal 1: the spike API, http://127.0.0.1:4100
pnpm --filter @parity/spike-3-next dev         # terminal 2: the spike page, http://localhost:3100
```

```powershell
# Terminal 3: the proxy, as its own Compose project so your dev proxy is untouched.
$env:PROXY_PORT = "8081"; $env:API_UPSTREAM = "host.docker.internal:4100"; $env:WEB_UPSTREAM = "host.docker.internal:3100"
docker compose -p parity-spike up -d proxy
Remove-Item Env:PROXY_PORT, Env:API_UPSTREAM, Env:WEB_UPSTREAM
```

```bash
pnpm --filter @parity/spike-3 test:stack       # terminal 4: 12 tests; reads SPIKE_3D_STACK_URL from .env
```

- On bash, the proxy line is `PROXY_PORT=8081 API_UPSTREAM=host.docker.internal:4100 WEB_UPSTREAM=host.docker.internal:3100 docker compose -p parity-spike up -d proxy`.
  Set the variables in the shell and not in `.env`: Compose would then also apply them to your dev proxy.
- The first request to the page compiles it under `next dev`, which can take up to a minute. The test allows for it.
- A `502` is the same problem as in "Single origin" above. Set `SPIKE_3D_API_HOST=0.0.0.0` in `.env` and restart
  `stack:serve`. **That opens the spike API to your network**, with sign-up on, so stop it when you are done.
- `test:stack` prints `[3D observation]` lines. They record what the stack did and do not pass or fail it.
  The `proxy-info` line mattered most for T0b.6 (answered in 3F). On the Windows run `ip` was `127.0.0.1` and `forwardedFor` was
  `172.19.0.1` (`RESULT.md`, 3D, answer 6).
- Without `SPIKE_3D_STACK_URL` the stack test skips itself, so `pnpm test` and CI never need Docker. Set it in
  `.env` and not in your shell: `pnpm test` does not read `.env`, and a variable exported in the shell would
  make it try the stack.
- To stop: `Ctrl+C` in terminals 1 and 2, and `docker compose -p parity-spike down`.

**In the browser** (a script has no CORS enforcement, so this is the part only you can check). Open
`http://localhost:8081/` (use `localhost`, not `127.0.0.1`), and open DevTools.

1. The page says "The API rejected this request: 401 UNAUTHENTICATED." The address bar does not change: there is
   no redirect.
2. In the Console, sign up (change the email if you run this twice):
   `await fetch('/api/auth/sign-up/email', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Browser Spike', email: 'browser@example.com', password: 'correct horse battery' }) }).then(r => r.status)`
   It prints `200`.
3. Reload. The page says "Signed in as Browser Spike (browser@example.com), role VIEWER."
4. Application > Cookies > `http://localhost:8081`: one `better-auth.session_token`, `HttpOnly` ticked,
   `SameSite` Lax, Path `/`, `Secure` not ticked (plain http).
5. In the Console: `await fetch('/api/v1/me').then(r => r.json())` prints the user. In the Network tab, the
   request has no `OPTIONS` (preflight) before it, and the Console shows no CORS error.
6. Delete the cookie and reload. The page is back to "rejected 401".

3D passed on 13 Dec 2026 (test green, six steps as described), and T0b.4 is ticked in `BUILD_PLAN.md`.

- The page is `spikes/spike-3-next/app/page.tsx`; the logic is in `lib/me.ts` and `lib/view.ts`, with its tests in
  `spikes/spike-3-next/test`. The live API is `src/stack-server.ts` in `spikes/spike-3-fastify`.
- `trustProxy` is off and the login limiter is off in this stack on purpose (ADR 0016, 3D, decision 4). 3F turns both on, with
  environment variables set in the shell of the `stack:serve` terminal and not in `.env`.
- What was proven, what was not, and the measured behaviour: `spikes/spike-3-fastify/RESULT.md` (3D).

### 3F: proxy details and real signed fixtures (T0b.6)

Two parts. **Part 1** (scenario 9) runs the 3D API behind a Caddy that ends TLS, with the proxy named and the
login limit on. It needs Docker and the 3B database, and no accounts. **Part 2** (scenario 10) captures real
signed webhooks from Paystack and Flutterwave test mode. It needs your test accounts and a tunnel, and it is
the part only you can do.

3F passed on 16 Dec 2026 (`test:proxy` 6 of 6, `real-fixtures.test.ts` 46 of 46, both on your machine), and T0b.6 is
ticked in `BUILD_PLAN.md`. The steps below stay for anyone who needs to capture again, for example when a provider
changes what it sends.

```bash
pnpm install                                   # no new dependency: the lockfile does not change
pnpm typecheck
pnpm test                                      # no database, no Docker. The proxy tests skip themselves; the real-fixtures tests run over the committed captures
```

#### Part 1: TLS, a named proxy and the login limit (scenario 9)

The 3B database and the `.env` lines from 3D are assumed (`stack:prepare` has been run). Ports: API 4100 (as in
3D) and Caddy 8443. Set the first three variables in the shell and not in `.env`, or they change the 3D stack.

```powershell
# Terminal 1: the API, told its public origin is https, with the proxy named and the limiter on.
$env:SPIKE_3D_PUBLIC_ORIGIN = "https://localhost:8443"
$env:SPIKE_3F_LOGIN_LIMIT = "on"
$env:SPIKE_3F_TRUST_PROXY = "127.0.0.1"
pnpm --filter @parity/spike-3 stack:serve

# Terminal 2: Caddy with TLS, as its own Compose project, then its local CA certificate (a public file).
docker compose -f spikes/spike-3-fastify/proxy/compose.tls.yml up -d
docker compose -f spikes/spike-3-fastify/proxy/compose.tls.yml cp proxy:/data/caddy/pki/authorities/local/root.crt "$env:TEMP\parity-spike-3f-root.crt"
```

Then put these two lines in `.env` (see `.env.example`), with the real path of the file you just copied, and run the
test (terminal 3):

```bash
# SPIKE_3F_TLS_URL=https://localhost:8443
# SPIKE_3F_CA_FILE=C:\Users\you\AppData\Local\Temp\parity-spike-3f-root.crt
pnpm --filter @parity/spike-3 test:proxy       # 6 tests
```

- **The address in `SPIKE_3F_TRUST_PROXY`** is the address the API sees Caddy at. On Docker Desktop for Windows it was
  `127.0.0.1` in 3D. On Linux it is the Compose network's gateway (`172.x.0.1`). If it is wrong, the test names the
  right one in its failure message: "Start stack:serve with SPIKE_3F_TRUST_PROXY=...". Never use `true`, `*` or a number:
  the API refuses to start, and the reasons are in ADR 0016, 3F.
- A rerun within a minute of the last one waits for the login limit to reset (up to about 70 seconds, with a
  line saying so). That is the limiter working, not a hang.
- `test:proxy` prints `[3F observation]` lines. They record what the stack did and do not pass or fail it. Copy them
  into `RESULT.md` (3F). One of them says whether the peer and the client address were the same here; if so, this
  run could not show `request.ip` moving off the peer, and that stays unproven until the hosted proxy (T0b.13).
- To stop: `Ctrl+C` in terminal 1, `docker compose -f spikes/spike-3-fastify/proxy/compose.tls.yml down` (add `-v` to
  also throw away the local CA, after which the certificate file must be copied again), and close the PowerShell
  window or `Remove-Item Env:SPIKE_3D_PUBLIC_ORIGIN, Env:SPIKE_3F_LOGIN_LIMIT, Env:SPIKE_3F_TRUST_PROXY`.

**In the browser** (the one claim a script cannot make). While Part 1 is running, open `https://localhost:8443/api/v1/me`.
The browser warns that the certificate is not trusted: it comes from Caddy's own CA, on purpose. Continue anyway.

1. The page shows the 401 problem. Open DevTools.
2. In the Console, sign up (change the email if you run this twice):
   `await fetch('/api/auth/sign-up/email', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'TLS Spike', email: 'tls@example.com', password: 'correct horse battery' }) }).then(r => r.status)`
   It prints `200`.
3. Application > Cookies > `https://localhost:8443`: one cookie, named **`__Secure-better-auth.session_token`** (not
   `better-auth.session_token`), with `HttpOnly` and `Secure` ticked, `SameSite` Lax, Path `/`, and no Domain.
4. `await fetch('/api/v1/me').then(r => r.json())` prints the user.
5. Run six sign-ins with a wrong password:
   `for (let i = 0; i < 6; i++) console.log((await fetch('/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong password here' }) })).status)`
   It prints `401` four times, then `429` (the sign-up in step 2 used one of the five).

If step 3 shows no cookie, write down the browser and what DevTools says about it. That is a finding, not a failure of the notes.

#### Part 2: real signed webhooks (scenario 10)

Do this once you have the two test accounts (`WEEK1_SETUP.md`, which is not in the repo snapshot this was written from, has
the account steps). Use **test mode only**, and a **made-up customer** (for example `spike3f@example.com`): a captured body
cannot be scrubbed, because scrubbing breaks the signature, and it is committed.

1. Make a token and start the capture endpoint (terminal 1). It listens on `127.0.0.1:4300` and writes to
   `spikes/spike-3-fastify/test/fixtures/real/captures`.
   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(18).toString('base64url'))"
   # put it in .env as SPIKE_3F_CAPTURE_TOKEN=<that value>
   pnpm --filter @parity/spike-3 capture:serve
   ```
2. Open a tunnel to it (terminal 2), with any tunnel you like, for example `cloudflared tunnel --url http://127.0.0.1:4300` or
   `ngrok http 127.0.0.1:4300`. Neither has been tried here. **The endpoint is open to the internet while the tunnel is up**:
   the token in the path is all that keeps strangers out (a wrong one gets 404), it caps each body at 1 MiB and the folder at
   200 captures, and it never logs a body or a signature. Stop the tunnel when you are done.
3. **Paystack, test mode.** Set the webhook URL to `https://<tunnel-host>/capture/paystack/<token>` and generate a webhook
   signing secret (a `whsec_...` value; the API secret key `sk_test_...` is a different thing and is never committed). Then:
   - make a test payment: a `charge.success` arrives, carrying `Paystack-Signature`;
   - **rotate** the signing secret with an overlap (1 hour is enough), and make another payment: that delivery carries two `v1`
     entries. Keep BOTH secrets, the old and the new;
   - **resend** one delivered event from Paystack (the dashboard's event log, or the Events API): the same event arrives a second time.
4. **Flutterwave, test mode.** Set the webhook URL to `https://<tunnel-host>/capture/flutterwave/<token>` and a secret hash
   of your choosing (a long random string). Make a test payment: a `charge.completed` arrives. A v4 account sends
   `flutterwave-signature`; a v3 one sends `verif-hash`. Capture a v3 one too if you will support v3.
5. Stop the tunnel and the endpoint. Create `spikes/spike-3-fastify/test/fixtures/real/secrets.json` (the format is in the folder's
   `README.md`) with the Paystack signing secret(s) and the Flutterwave secret hash, then format it:
   `pnpm exec prettier --write spikes/spike-3-fastify/test/fixtures/real/secrets.json`.
6. Run the checks, and keep the output:
   ```powershell
   $env:SPIKE_3F_OBSERVE = "1"; pnpm --filter @parity/spike-3 exec vitest run real-fixtures.test.ts; Remove-Item Env:SPIKE_3F_OBSERVE
   ```
   Every test should pass. "has every kind of capture T0b.6 asks for" lists what is still missing. If a test about the Flutterwave
   header fails, that is the answer to the v4 documentation conflict and the verifier must change; tell me, and do not edit a
   capture. To also check the deprecated `X-Paystack-Signature`, put your `sk_test_...` key in `.env` as
   `SPIKE_3F_PAYSTACK_SECRET_KEY` first.
7. **Make the committed secrets dead.** Revoke or rotate every secret in `secrets.json` in its dashboard, then delete
   `SPIKE_3F_CAPTURE_TOKEN` from `.env` and commit `spikes/spike-3-fastify/test/fixtures/real`. Do not convert line endings in
   those files. `.gitattributes` in that folder stops git doing it, and the tests notice if it happened.
8. Copy the `[3F observation]` lines into `RESULT.md` (3F, "Answers"), then tick T0b.6 in `BUILD_PLAN.md`.

- What was proven, what was not, and the measured behaviour: `spikes/spike-3-fastify/RESULT.md` (3F). The decisions: ADR 0016, 3F.
- The captures are real, the checks over them are `test/real-fixtures.test.ts`. The same checks run over made-up captures in
  `test/real-fixtures.synthetic.test.ts`, which proves the capture endpoint keeps bytes exactly and the checks work.


## Spike 1: locking harness (T0b.7)

A harness that starts N worker processes against one Postgres, each repeatedly trying to match random,
overlapping sets of 1 to 4 records, and then audits the database. T0b.7 holds the harness and strategy 1
(`SELECT ... FOR UPDATE` in id order, re-check, insert). T0b.8 adds the other strategies and the decision (ADR 0017: strategy 1).
The five strategies for `--strategy` are `for-update-ordered`, `optimistic-version`, `serializable-retry`, `index-only` and
`advisory-lock`. Add `--markdown` to print the tables used in `spikes/spike-1-concurrency/RESULT.md`.
It uses a throwaway database, `recon_spike1`, and never the dev database: `src/env.ts` refuses any URL whose
database is not `recon_spike1`.

```bash
docker compose up -d --wait db
docker compose exec db psql -U postgres -c "CREATE DATABASE recon_spike1"   # once
# In .env, uncomment SPIKE_1_DATABASE_URL (see .env.example), then:
pnpm install                                   # also generates the spike's own Prisma client; commit the lockfile change
pnpm --filter @parity/spike-1 generate          # only after a Prisma schema change if you skip pnpm install
pnpm --filter @parity/spike-1 typecheck
pnpm exec vitest run spikes/spike-1-concurrency   # 124 unit tests, no database, no Docker: the database tests skip themselves
pnpm --filter @parity/spike-1 test:db             # 62 database tests
pnpm --filter @parity/spike-1 spike:run           # the acceptance run: 2, 4, 8 and 16 workers, 10,000 attempts each
```

- `spike:run` prints one row per worker count and ends with `PASS` (exit code 0) or `FAIL` and the reasons
  (exit code 1). Exit code 2 is a bad option or a missing or wrong `SPIKE_1_DATABASE_URL`. `--help` lists the
  options. A passing row has `double` 0, `failed` 0 and `unique viol.` 0. `deadlock retries` is expected to be
  0 for strategy 1, because the locks are taken in id order. The speed columns depend on your machine and on
  Docker, so read them against each other (2 workers against 16), not as absolute numbers.
- Attempts run in rounds (`--round-size`, default 500). The match tables are emptied between rounds, because every
  successful match uses its records up: a 1,000-record pool is spent after about 400 matches, and the rest of
  the attempts would be cheap rejections with no contention left to test. After each round an audit query counts
  records that are in two active matches of the same leg. It reads the rows and does not use the unique index.
- `--index off` drops `spike_match_item_one_active_per_leg` first. With the index on, a double match cannot
  happen whatever the locking does, so a clean run proves little about the locking. Run strategy 1 both ways:

  ```bash
  pnpm --filter @parity/spike-1 spike:run --index off --attempts 5000
  ```

- Two controls are broken on purpose, to show that the harness can see the failures it reports as zero.
  Use a small pool and few attempts so they finish quickly:

  ```bash
  # No lock, no index: double must be above 0 (the auditor sees the race)
  pnpm --filter @parity/spike-1 spike:run --strategy control-no-lock --index off --workers 4,8 --attempts 1000 --round-size 250 --pool 100
  # No lock, index on: double stays 0 and `unique viol.` is above 0 (the index is the safety net)
  pnpm --filter @parity/spike-1 spike:run --strategy control-no-lock --index on --workers 4,8 --attempts 1000 --round-size 250 --pool 100
  # Locks in random order: `deadlock retries` must be above 0 and `failed` 0 (about 20 seconds, each deadlock costs 1 s)
  pnpm --filter @parity/spike-1 spike:run --strategy control-unordered-locks --workers 8 --attempts 600 --round-size 150 --pool 30
  ```

  A control's `PASS` only means the harness itself was consistent (every attempt accounted for, the workers' count
  of matches equal to the database's). Its failures are the result.
- The three tables copy the shape of `source_record`, `match` and `match_item` (DATA_MODEL.md section 4.7) and are
  built by `sql/schema.sql`, not by a migration. Left out on purpose: enums (the leg is text with a CHECK), the
  `match_item` insert-guard and reversal triggers, RLS and the runtime roles. The harness connects as the
  superuser, so it says nothing about column grants or row-level security on `FOR UPDATE`. T4b.2 and T4b.5 cover
  the real tables.
- `pnpm install` adds `@parity/spike-1` to `pnpm-lock.yaml`. Commit it: CI installs with `--frozen-lockfile`.
- The root `pnpm test` runs the unit tests and skips the database tests, because it does not read `.env`. Do not
  export `SPIKE_1_DATABASE_URL` in your shell before running it. The database tests are not part of CI.
- `pnpm test:db` (the `packages/db` one) runs every `.db.test.ts` file in the repo with `.env` loaded. With
  `SPIKE_1_DATABASE_URL` set it also runs this spike's database tests, which only touch `recon_spike1`.
- Prisma 7.10.1 findings (the full list is in `RESULT.md`): `SELECT pg_sleep(...)` fails through `$queryRaw`
  (Prisma cannot read a column of type `void`, so select a constant `FROM pg_sleep(...)`), and a raw
  `FOR UPDATE` works inside an interactive transaction. Postgres errors keep their code in
  `meta.driverAdapterError.cause.originalCode`: a deadlock is Prisma code `P2010` with `40P01`, and the unique
  index firing is `P2010` with `23505` for a raw insert and `P2002` with `23505` for a model insert.
  `src/errors.ts` reads that field first. `test/spike-1.db.test.ts` provokes all three against a real
  database, so an upgrade that moves the field fails a test.

## Spike 2: pg-boss with Prisma (T0b.9 to T0b.12)

Spike 2 tests the queue and the transaction boundary (ARCHITECTURE.md section 9). T0b.9 is part 2A, atomic
enqueue: in one `prisma.$transaction` a business row (`spike_order`) and a pg-boss job are written with
`boss.send(..., { db: fromPrisma(tx) })`, and the tests check that a commit leaves both and a rollback leaves
neither. T0b.10 is part 2B: a worker process killed with `SIGKILL`, retries with backoff, the dead-letter queue,
manual requeue and duplicate enqueue. T0b.11 is part 2C: the transactional worker, the three pg-boss modes, the
privileges each login needs, pool sizes with a 200-request burst, and the API and worker as two separate processes.
T0b.12 is part 2D: an outbox built next to the pg-boss path, run through the same crash, retry and requeue scenarios, and compared with it (ADR 0018: pg-boss with transactional enqueue stays). It uses a throwaway database, `recon_spike2`, and never the dev database: `src/env.ts` refuses any URL whose
database is not `recon_spike2`, because the tests drop the `pgboss` schema.

```bash
docker compose up -d --wait db
docker compose exec db psql -U postgres -c "CREATE DATABASE recon_spike2"   # once
# In .env, uncomment SPIKE_2_DATABASE_URL and, for part 2C, the three role URLs (see .env.example), then:
pnpm install                                   # also generates the spike's own Prisma client; commit the lockfile change
pnpm --filter @parity/spike-2 typecheck
pnpm exec vitest run spikes/spike-2-queue         # 161 unit tests; the database tests skip themselves
pnpm --filter @parity/spike-2 test:db             # 71 database tests in three files (22 in 2A and 2B, 23 in 2C, 26 in 2D; about 3 minutes; 169 s on the author's machine)
pnpm --filter @parity/spike-2 loc                 # the owned-code count behind ADR 0018
```

- Parts 2A and 2B log in as the superuser, so they say nothing about the runtime roles' privileges. Part 2C does:
  it provisions the `pgboss` schema the way the real migration will (the superuser only creates the schema, owned by
  `recon_owner`; the owner login installs pg-boss and creates the queues) and then runs the API and the worker as
  `recon_api_login` and `recon_worker_login`. pg-boss needs neither a superuser nor `pgcrypto`. The 2C groups that
  use the three role URLs skip themselves without them; a half-set or wrong-login URL fails loudly instead.
- The three dev logins (`recon_owner_login`, `recon_api_login`, `recon_worker_login`) come from
  `infra/postgres/init/02-dev-login-roles.sh`, which runs only on an empty volume. They are cluster-wide, so they work
  in `recon_spike2` too.
- Every run drops the `pgboss` schema and the `spike_order`, `spike_effect`, `spike_partial` and `spike_outbox` tables and installs
  pg-boss from scratch (schema version 48 with pg-boss 12.40.1).
- Parts 2B and 2D start a child process with `node --import tsx` and kill it with `SIGKILL`, so `tsx` is a devDependency
  of `@parity/spike-2`. `SIGKILL` also works on Windows. The 2B tests wait for real expiry and backoff, and run the
  pg-boss supervisor every second instead of every 60 seconds.
- A queue has to be created (`createQueue`) before the first `send`. `start()` does not create queues, and the API
  and worker roles are refused `createQueue`: the owner-run step creates them. A send-only instance still needs
  `start()`.
- `pnpm install` adds `@parity/spike-2` to `pnpm-lock.yaml`, T0b.10 adds `tsx` to it and T0b.11 adds `fastify`. Commit it: CI installs
  with `--frozen-lockfile`.
- The root `pnpm test` runs the unit tests and skips the database tests, because it does not read `.env`. Do
  not export `SPIKE_2_DATABASE_URL` in your shell before running it. The database tests are not part of CI.
- `pnpm test:db` (the `packages/db` one) runs every `.db.test.ts` file in the repo with `.env` loaded. With
  `SPIKE_2_DATABASE_URL` set it also runs this spike's database tests, which only touch `recon_spike2`.
- Part 2C starts the API and the worker as child processes (stopped by a `stop` line on stdin, so it also works on
  Windows) and includes one 30-second transactional handler. The children get only their own role's URL, never the
  superuser's.
- Part 2D prints `[2D]` lines (enqueue time, commit-to-effect latency, drain throughput, crash recovery). They have no pass or
  fail threshold on time. The author's numbers (21 Dec 2026) are in `RESULT.md` and ADR 0018. Run them again after a pg-boss or
  PostgreSQL upgrade. It adds no dependency and no environment variable.
- Evidence and exact versions: `spikes/spike-2-queue/RESULT.md`. The decision is `docs/adr/0018-queue-and-transaction-boundary.md`.

## Layout

`apps/web`, `apps/api`, `apps/worker`, `packages/{contracts,domain,application,db}` and
`tools/lint` and `spikes/*` (architecture spikes, kept as evidence and never imported by an app), plus `infra/postgres` for the database scripts, `.github/workflows` for CI and the root `Caddyfile` for the proxy. `packages/db` holds the Prisma schema
and config, the client factory and the connection check. `packages/contracts` holds the Zod schemas that the API and the web app share (money, problem details, pagination, records) and the error code table, which a test checks against `BACKEND_CONTRACT.md`. Shared tool versions live in the `catalog:` block of `pnpm-workspace.yaml`.
See `docs/adr/0001-monorepo-tooling.md` for why.

## Import boundaries

`apps/web` may import only `@parity/contracts`. `domain` imports no other workspace package.
`packages/*` never import `apps/*`. A broken rule fails `pnpm lint` with a message that names
the rule in ARCHITECTURE.md.

## CI

`.github/workflows/ci.yml` runs on every push and pull request, as two parallel jobs. Each one is
just the commands below, so you can reproduce a red run on your machine.

**`static`** (no Docker):

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm -r typecheck
pnpm test
```

**`database`** (needs Docker; it starts the same Compose database as a developer machine):

```bash
cp .env.example .env
docker compose up -d --wait db
pnpm db:suite --build-only
pnpm db:suite --prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code
pnpm test:db
pnpm db:suite --tests-only
```

- The drift check runs on the freshly built database, before the checks, because the checks insert
  fixture rows. Exit code 2 means the database and `schema.prisma` differ. Read `docs/prisma-drift.md`
  before repairing it, and never apply `migrate diff --script` output blindly.
- Node comes from `.nvmrc` and pnpm from `packageManager` in `package.json`. Change them there, not
  in the workflow.
- CI installs with `--frozen-lockfile`, so commit `pnpm-lock.yaml` with every dependency change.
- Every action is pinned to a full commit SHA, with the release in a comment. To upgrade one, change
  both. `packages/db/test/ci-workflow.test.ts` fails if a pin becomes a tag or a step goes missing.
- When the `database` job fails, its last step prints the database log.
- Why Compose and not a `services:` container, and what CI does not cover yet: `docs/adr/0005-ci-pipeline.md`.

## Web (Next.js, T0.9)

```
pnpm --filter @parity/web dev     # http://localhost:3000
pnpm --filter @parity/web build   # production build
pnpm --filter @parity/web start   # serve the build
```

- The first `dev` or `build` downloads Fraunces, Source Sans 3 and Source Code Pro from Google Fonts
  and serves them from our own origin afterwards, so it needs internet access. Offline, `dev` falls
  back to system fonts with a warning, and `build` fails.
- `pnpm -r typecheck` runs `next typegen` in the web app first. That generates `next-env.d.ts`, which
  is git-ignored, so a fresh clone has none until it runs.
- The page at `/` is a placeholder that shows the tokens, the three typefaces, one icon and the theme
  control. S1 replaces it.
- `/records` lists the records from the API, so start the API first as described under "API" above
  (the 29 seeded records are in `recon_suite`, built by `pnpm db:suite --build-only`; a full `db:suite`
  run adds test fixtures). Without `ALLOW_UNAUTHENTICATED_DEV=true` the page shows the "sign in" state,
  and with the API stopped it shows "Records could not be loaded".
- Mock mode (T0.14) runs the web app with the API stopped. Put `API_MODE=mock` in `apps/web/.env.local`,
  restart `dev`, and `/records` shows the 29 seeded records. Add `?scenario=empty`, `?scenario=error` or
  `?scenario=slow` (a 3 second wait) to see those states; `ok` is the default, and a mistyped name is an
  error, not a fallback. To use the API again, remove the line (or set `API_MODE=real`) and restart.
  It changes only what Server Components fetch: the `/api/*` rewrite and the proxy below still reach the
  real API. It is refused unless `NODE_ENV` is `development` or `test`, so `start` will not run it.
  Why and how: `docs/adr/0014-mock-mode.md`.
- `/dev/states` draws the records screen in every state from fixtures. Like `/dev/glyphs`, it is served
  by `pnpm dev` only.
- `/dev/glyphs` (the glyph test and the Money samples) is served by `pnpm dev` only. `start` runs a
  production build, so it answers 404 there.
- To try the dev server on a phone, start it with `-H 0.0.0.0`, open `http://<your-LAN-IP>:3000`, and
  list that address (wildcards work, such as `172.20.10.*`) in `allowedDevOrigins` in
  `apps/web/next.config.ts`. Without it Next blocks the dev socket and client components do not
  respond. The clipboard needs HTTPS, so a copy button shows "Copy failed" on plain `http`.
- Server Components reach the API at `API_INTERNAL_URL` (default `http://127.0.0.1:4000` under
  `dev`). `start` runs in production mode, so it needs the variable once a page calls the API. Next
  reads `apps/web/.env.local`, not the root `.env`.
- Web tests live in `apps/web/test` and run from the repo root with `pnpm test`.
- Design source: `DESIGN.md`. Structure and rules: `FRONTEND_ARCHITECTURE.md`. Decisions made while
  building: `docs/adr/0009-nextjs-skeleton.md`, `docs/adr/0010-money-component.md`, `docs/adr/0011-api-client.md`, `docs/adr/0012-records-page.md` and `docs/adr/0014-mock-mode.md`.

## Single origin (Caddy, T0.13)

The browser should see one origin: the page and `/api/*` both come from `http://localhost:8080`.
Cookies stay first-party and the API needs no CORS. Caddy runs in Compose and reaches the API and the
web app that `pnpm` runs on this machine.

```bash
docker compose up -d --wait db                 # the API's /readyz needs the database
pnpm --filter @parity/api dev                  # terminal 1: http://127.0.0.1:4000
pnpm --filter @parity/web dev                  # terminal 2: http://localhost:3000
docker compose up -d proxy                     # terminal 3: http://localhost:8080
curl.exe -i http://localhost:8080/api/v1/records   # the API, through the proxy
curl.exe -i http://localhost:8080/healthz          # NOT the API: the web app's 404
```

Then open `http://localhost:8080/records`. Use `localhost`, not `127.0.0.1`: Next blocks its dev socket
from an origin it does not know, and only `localhost` is allowed by default.

| Variable       | Default                       | Meaning                                       |
| -------------- | ----------------------------- | --------------------------------------------- |
| `PROXY_PORT`   | `8080`                        | Host port, published on `127.0.0.1` only.     |
| `API_UPSTREAM` | `host.docker.internal:4000`   | Where the proxy sends `/api` and `/api/*`.    |
| `WEB_UPSTREAM` | `host.docker.internal:3000`   | Where the proxy sends everything else.        |

- Set them in the root `.env` (Compose reads it). `docker compose stop proxy` stops it. After editing
  the `Caddyfile` run `docker compose restart proxy`; if the container still shows the old file (a
  Windows bind-mount quirk), run `docker compose up -d --force-recreate proxy`.
- A `502` with an empty body means an upstream is not reachable: the app is stopped, or it listens on
  `127.0.0.1` and the container cannot reach it. Check `docker compose logs proxy` first. The web app
  already listens on every interface under `next dev`. For the API, set `HOST=0.0.0.0` in `.env` and
  restart it. **That opens the API to your network**, and with `ALLOW_UNAUTHENTICATED_DEV=true` anyone
  there can read the records. Keep the flag off, or stay on a network you trust, and answer Windows
  Firewall's prompt for private networks only.
- Without Docker, `pnpm --filter @parity/web dev` alone gives one origin too: `next dev` rewrites
  `http://localhost:3000/api/*` to `API_INTERNAL_URL`. Production builds have no such rewrite.
- Server Components still call the API directly at `API_INTERNAL_URL`, not through the proxy.
- `/healthz` and `/readyz` are not routed. Check them on `http://127.0.0.1:4000`.
- The tests are `packages/db/test/proxy-config.test.ts` (routing, pinned image, loopback port, no CORS)
  and `apps/web/test/dev-api-proxy.test.ts`. They read files and run no container. Why it is built this
  way: `docs/adr/0013-single-origin.md`.
- The same `Caddyfile` is run on other ports by spike 3D (see "3D" under "Spike 3" above).