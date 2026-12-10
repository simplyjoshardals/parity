# ADR 0015: Worker skeleton with heartbeat

Status: Accepted, 10 Dec 2026 (task T0.15)

## Context

BUILD_PLAN T0.15 asks for a Node process that connects, writes `worker_heartbeat` every 10 seconds
and shuts down gracefully on SIGTERM. The table, its grants and the contract line already exist
(migration 0130; BACKEND_CONTRACT: `/ops/health` reports the worker as `down` when there is no
heartbeat in 30 seconds). `apps/worker` was an empty placeholder. Job processing (pg-boss) is a later
task, so this one builds only the process around it.

## Decisions

1. **The worker has its own login and its own variable.** `DATABASE_URL` is the API's login
   (`recon_api_login`), which may only SELECT from `worker_heartbeat`. The worker reads
   `WORKER_DATABASE_URL` (`recon_worker_login`) and never falls back to `DATABASE_URL`, so a
   missing variable is an error and not a silent switch to the wrong role. Pointing it at the API
   login anyway fails on the first write with `permission denied` and the process exits.
2. **One statement writes the heartbeat, in `packages/db`.** `recordHeartbeat` is
   `INSERT ... ON CONFLICT (worker_id) DO UPDATE SET last_seen_at = now()`. Both timestamps come
   from the database clock, so the API's 30 second check never depends on the worker machine's
   clock, and `started_at` is only ever written by the insert. `removeHeartbeat` deletes the
   worker's own row. Postgres access stays in `packages/db`, as in ADR 0006.
3. **`worker_id` is new on every start:** the host name plus 8 random hex digits. A process id would
   not do: in a container it is always 1, so a restart would reuse the old row and keep a wrong
   `started_at`. `details` holds `{pid, hostname}` so a person can tell rows apart. `version` stays
   empty: `/ops/health` reads only the state and `last_seen_at`.
4. **The loop schedules the next beat after the previous one ends** (chained `setTimeout`, not
   `setInterval`), so a slow database cannot pile up overlapping writes. The first beat must work:
   if it fails, the worker logs one line and exits 1, because a worker that cannot write its
   heartbeat should be seen failing, not look healthy. After that a failed beat is logged with the
   number of failures in a row and retried at the next tick, and the process stays up. This matches
   "database briefly unavailable: jobs resume" in ARCHITECTURE section 8.
5. **Shutdown on SIGTERM or SIGINT:** stop the loop, wait for a beat in flight, delete the worker's
   own row, disconnect, exit 0. A timer exits 1 after 4 seconds, which keeps the "under 5 seconds"
   criterion with a margin. Deleting the row means a clean stop shows as "worker down" at once;
   a worker that crashes leaves its row, and the API shows it as down 30 seconds later. If the delete
   itself fails (database down at that moment) the worker still exits 0 and the row ages out.
   Pruning old rows of crashed workers is not built: the grant exists, a later task can use it.
6. **Logging:** Pino 10.4.0, a direct dependency because there is no Fastify here to carry it,
   added to the catalog (published 2 Oct 2026, so past the two-week rule of ADR 0001). Same
   configuration as the API: JSON lines and the same redaction paths. A database error is logged
   only as the one-line message from `classifyDatabaseError`, never the raw error, which can carry
   the connection string.
7. **Tests.** Unit: `config.test.ts` and `heartbeat.test.ts` (fake timers, no database, run by
   `pnpm test`). Database, as the worker login: `worker-heartbeat.db.test.ts` (insert, update keeps
   `started_at`, delete only its own row). Process: `shutdown.db.test.ts` starts the real worker,
   sends a real SIGTERM and checks exit code 0 in under 5 seconds and the row gone. Node cannot
   deliver SIGTERM on Windows, so that test skips there and runs in CI on Linux; on Windows, Ctrl+C
   (SIGINT) goes through the same shutdown code. `pnpm test:db` now needs `WORKER_DATABASE_URL` and
   stops with a message if it is missing, so a stale `.env` cannot make these tests vanish quietly.
   They commit rows under unique ids and delete them again, so the seed and the 84 checks are
   undisturbed.

## Not in T0.15

- `/healthz` and `/readyz` on the worker. ARCHITECTURE 3.13 mentioned them; the heartbeat row is the
  worker's liveness signal until a task gives it an HTTP port. ARCHITECTURE now says so.
- A Compose service for the worker (there is no Dockerfile yet; the API and web also run on the host).
- pg-boss and job handling; the `version` column.
- Pruning stale rows left by crashed workers.

## Consequences

- `pnpm-lock.yaml` changes and must be committed, because CI installs with `--frozen-lockfile`.
- Everyone needs the new `WORKER_DATABASE_URL` line from `.env.example` in their `.env`.
- `apps/worker` now depends on `@parity/db`, in the allowed direction (apps to packages).
- `pnpm test` at the root also runs `apps/worker/test`, so CI covers the worker with no workflow change.
