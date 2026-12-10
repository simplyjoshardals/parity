# ADR 0011: Typed API client (T0.11)

Status: Accepted, 9 Dec 2026 (task T0.11)

## Context

BUILD_PLAN T0.11 asks for one typed client with a server and a browser fetcher, error mapping from
problem+json and response validation in development. It is the first web code that imports
`@parity/contracts` at runtime.

## Decisions

1. **Relative imports in `packages/contracts/src` end in `.ts`**, with `allowImportingTsExtensions`
   in the base tsconfig (allowed because everything is `noEmit`). Turbopack in Next 16.4.6 does not
   resolve `./x.js` to `x.ts`, and neither `transpilePackages` nor `experimental.extensionAlias`
   changed that. Running Next with `--webpack` was the alternative. A test in the package fails if a
   `.js` specifier comes back, because CI does not run `next build`.
2. **Failures are thrown as one `ApiError` with a `kind`**: `problem`, `http`, `network`, `timeout`
   or `invalid_response`. The contract's codes describe only answers the API gave, so no code was
   invented for the rest. `code` is set only for `problem`.
3. **Error bodies are validated in every environment, success bodies in development and tests only.**
   A success body must be JSON everywhere. The client returns the body as received, not the parsed
   copy, so both environments hand the UI the same data. Response schemas must not transform.
4. **The server client forwards the raw `cookie` header.** `cookies().toString()` re-encodes values
   (`a=b/c+d` arrived as `a%3Db%2Fc%2Bd`).
5. **A 10 second timeout**, so a hung API cannot leave a page loading for ever. A timed-out write may
   still have happened; the first mutation must handle that with its idempotency key.
6. **Only `records.list`, only GET.** Methods arrive with their endpoints.
7. **`API_INTERNAL_URL` is an origin**, checked when a server client is made. It defaults to the
   local API in development and tests and is required otherwise.

## Consequences and not covered

- `browserApi` needs the single origin of T0.13 to reach the API from a real browser. Provided by
  T0.13 (ADR 0013): Caddy on `http://localhost:8080`, or the dev rewrite on `:3000`.
- Mock mode is T0.14 (done: ADR 0014). Mapping errors to screens is a later task.
- Production skips success validation, so a drifted API shows up as wrong data, not as an error.
- A Server Component must catch `ApiError` itself; `error.tsx` does not receive its fields in a
  production build.
- Checked with a temporary page against the real Fastify app and an in-memory repository, with fonts
  stubbed: success, 401 and a stopped API under `next dev`, and success under `build` and `start`.
  Not checked against Postgres.
