import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SUITE_DATABASE, withDatabase } from "./suite-helpers.js";

// `pnpm test:db`: runs the tests that need a real database (files ending in .db.test.ts) against the
// scratch database that `pnpm db:suite --build-only` builds and seeds. Plain `pnpm test` skips them.
// They only read, or write inside a transaction that is rolled back, so they never disturb the seed.
// The one exception is the worker heartbeat tests: they commit rows under unique ids (a rolled-back
// transaction would freeze now()) and delete them again, so the seed is left as it was.

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(packageRoot, "../..");

const runtimeUrl = process.env["DATABASE_URL"];
if (!runtimeUrl) {
  console.error("DATABASE_URL is not set. Copy .env.example to .env (this script reads it).");
  process.exit(1);
}

// The worker's tests need the worker's own login: the API's may only read worker_heartbeat. Missing is
// an error, not a skip, so a stale .env cannot make those tests silently disappear.
const workerUrl = process.env["WORKER_DATABASE_URL"];
if (!workerUrl) {
  console.error("WORKER_DATABASE_URL is not set. Add the line from .env.example to your .env.");
  process.exit(1);
}

// The same logins as the API and the worker use, pointed at the scratch database. Never printed: they
// hold passwords.
const suiteUrl = withDatabase(runtimeUrl, SUITE_DATABASE);
const suiteWorkerUrl = withDatabase(workerUrl, SUITE_DATABASE);

/** Vitest's own entry point, launched with node so no shell (and no .cmd file) is needed. */
function vitestEntryPoint(): string {
  const require = createRequire(path.join(repoRoot, "package.json"));
  const packageJsonPath = require.resolve("vitest/package.json");
  const manifest = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
    bin?: string | Record<string, string>;
  };
  const bin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.["vitest"];
  if (!bin) throw new Error("vitest's package.json declares no bin entry");
  return path.join(path.dirname(packageJsonPath), bin);
}

console.log(
  `Running the database tests against ${SUITE_DATABASE} (build it first: pnpm db:suite --build-only)`,
);

const child = spawn(process.execPath, [vitestEntryPoint(), "run", ".db.test.ts"], {
  cwd: repoRoot,
  env: {
    ...process.env,
    SUITE_DATABASE_URL: suiteUrl,
    SUITE_WORKER_DATABASE_URL: suiteWorkerUrl,
  },
  stdio: "inherit",
});
child.on("error", (error) => {
  console.error(error.message);
  process.exit(1);
});
child.on("close", (code) => process.exit(code ?? 1));
