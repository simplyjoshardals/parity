# ADR 0013: Single origin with Caddy (T0.13)

Status: Accepted, 9 Dec 2026 (task T0.13)

## Context

ARCHITECTURE.md 3.4 puts the web app and the API behind one origin, so cookies stay first-party and
the API needs no CORS. BUILD_PLAN T0.13 asks for a Compose service for Caddy (`/api/*` to the API,
everything else to web) and a dev rewrite as an alternative. Done when one URL serves the page and the
API, and no CORS configuration exists anywhere. The API and the web app run on the host with `pnpm`,
and neither has a Dockerfile, so the proxy has to reach them from inside a container.

## Decisions

1. **Caddy runs in Compose and reaches the apps through `host.docker.internal`.** `API_UPSTREAM` and
   `WEB_UPSTREAM` default to `host.docker.internal:4000` and `:3000`, and `PROXY_PORT` to `8080`. An
   `extra_hosts: host-gateway` line makes the name work on Linux as well as Docker Desktop. The
   `api` service that ADR 0006 listed under T0.13 is not built: the BUILD_PLAN entry does not ask for
   it, and one origin needs only an upstream address.
2. **Two routes: `/api` and `/api/*` to the API, everything else to web.** The prefix is passed on
   unchanged, because the API serves `/api/v1/...` itself, so `handle_path` and `strip_prefix` are
   banned by a test. `/healthz` and `/readyz` are not routed (ADR 0006): through the proxy they reach
   the web app and answer its 404. Caddy's `path` matcher ignores case, so `/API/v1/...` also reaches
   the API, which answers a problem+json 404 because Fastify's routes are case-sensitive.
3. **Loopback only, plain HTTP.** The port is published on `127.0.0.1`, like the database, and `8080`
   avoids the port 80 that Windows often holds. `auto_https off` and `admin off`: TLS belongs to the
   hosted setup (T0b.6). With the admin endpoint off there is no `caddy reload`, so a Caddyfile
   change needs `docker compose restart proxy`.
4. **The image is `caddy:2.11.9-alpine`, exact.** 2.11.9 was released on 5 Nov 2026, past the
   two-week guard of ADR 0001. Do not go below 2.11.6: that release finished a fix to how Caddy's
   path matchers handle backslashes (CVE-2026-52844), and `path` is what routes `/api`.
5. **The dev rewrite is `next dev` only.** `apps/web/lib/dev-api-proxy.ts` returns
   `/api/:path*` to `API_INTERNAL_URL` when `NODE_ENV` is `development` and nothing otherwise, so a
   production build has no rewrite and never reads the variable. It repeats the five-line origin check
   of `apiBaseUrl` (same message) rather than importing `lib/api/server.ts`, which pulls in
   `next/headers` and would change working code.
6. **Both give the browser one origin, and neither replaces the other.** With Caddy, `/api` goes
   straight to the API. With the rewrite, `:3000/api` goes through Next. Server Components still call
   the API directly at `API_INTERNAL_URL` (ADR 0011) and never pass through the proxy.
7. **Guards.** `packages/db/test/proxy-config.test.ts` reads the Caddyfile, Compose file and API
   sources as text, beside the other infra tests, and fails if routing, the pinned image, the loopback
   port or the no-CORS rule changes. `apps/web/test/dev-api-proxy.test.ts` covers the rewrite.
8. **`.gitattributes` forces LF for `Caddyfile`**, like `.sh` and `.sql`: it is read inside a Linux
   container.

## Not in T0.13

- **`trustProxy`.** ADR 0006 listed it under T0.13, but BUILD_PLAN T0b.6 owns it (login rate limit by
  client IP behind Caddy). Until then the API sees the proxy's address as the client. Caddy already
  sets `X-Forwarded-For`, `-Proto` and `-Host`.
- **TLS, `Secure` cookies and a container for the API or web** (T0b.6 and deployment).
- **Large uploads through the dev rewrite.** FRONTEND_ARCHITECTURE.md keeps this open for S3. The
  Caddy path has no such limit known, but is not tested with a large file either.

## Consequences

- Open the app at **`http://localhost:8080`**, not `http://127.0.0.1:8080`. Next blocks the dev socket
  (`/_next/webpack-hmr`) from an origin it does not know, and only `localhost` is allowed by default.
  Seen with Next 16.4.6 when `127.0.0.1` was used. Client components then do not respond.
- If the container cannot reach an app that listens on `127.0.0.1`, the proxy answers 502 with an
  empty body (the web client already maps that to an `http` error). The fix is `HOST=0.0.0.0` for the
  API, which opens it to the local network. docs/SETUP.md explains the risk.
- A phone cannot use the proxy as published. Use `pnpm --filter @parity/web dev` with the LAN address
  (docs/SETUP.md, "Web") or change the port mapping by hand.
- The dev rewrite and Caddy can behave differently on trailing slashes, request body size and timeouts.
  Not measured.
- With the API stopped, the proxy answers 502 with an empty body, but the dev rewrite on :3000 answers a plain 500. 
  Both mean "the API is not reachable".

## Verification

Checked here, without Docker: the Caddyfile passes `caddy validate` and `caddy fmt` on Caddy 2.11.9;
the real Caddyfile in front of stand-in servers routed `/`, `/api`, `/api/v1/...`, `/apix` and the
probes as described, passed cookies and `Set-Cookie` through, streamed chunks as they arrived, upgraded
a WebSocket, and answered 502 with no body when an upstream was down; `next dev` 16.4.6 loaded
`next.config.ts` with its import and rewrote `/api/*` with the cookie intact; the 31 new tests pass and
fail for six deliberate breakages (a stripped prefix, a CORS header, a routed probe, a floating image
tag, a LAN port and a CORS dependency).

**Not checked:** the Compose service itself, `host.docker.internal` from the container on Docker Desktop
for Windows, the `caddy:2.11.9-alpine` pull, the real Fastify API and Postgres behind it, a real browser,
and the whole repo's `pnpm test`, `pnpm lint` and `pnpm -r typecheck`. T0.13 stays unticked in BUILD_PLAN
until the "Single origin" steps in docs/SETUP.md pass on the real stack.
