// Builds a scratch database with Prisma migrations and runs the db-kit suite (84 checks) on it.
//   pnpm db:suite                    everything
//   pnpm db:suite --build-only       recreate the scratch database, migrate, seed. Stop there.
//   pnpm db:suite --tests-only       run the checks on the existing scratch database
//   pnpm db:suite --mutate <name>    apply one named schema change to the scratch database
//   pnpm db:suite --prisma <args>    run the Prisma CLI pointed at the scratch database
// Needs the Compose database to be up. It only ever touches the database named in
// SUITE_DATABASE, never the dev database. See docs/adr/0004-prisma-migrations-and-drift.md.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describeDatabaseEnvError, parseDatabaseEnv, redactUrl } from "../src/database-env.js";
import { MUTATIONS } from "./mutations.js";
import { SUITE_DATABASE, judgeSuite, parseArgs, withDatabase } from "./suite-helpers.js";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(packageRoot, "../..");

type RunResult = { readonly code: number | null; readonly output: string };

/** Runs a command, streams its output to the terminal, and also returns it. No shell involved. */
function run(
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env?: NodeJS.ProcessEnv },
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      process.stdout.write(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      process.stderr.write(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  });
}

/** Runs a command inside the Compose `db` container (cwd = repo root, where docker-compose.yml is). */
function inContainer(command: readonly string[], env: readonly string[] = []): Promise<RunResult> {
  const envArgs = env.flatMap((pair) => ["-e", pair]);
  return run("docker", ["compose", "exec", "-T", ...envArgs, "db", ...command], { cwd: repoRoot });
}

/** Prisma's CLI entry point, launched with node itself so no shell (and no .cmd file) is needed. */
function prismaEntryPoint(): string {
  const require = createRequire(path.join(packageRoot, "package.json"));
  const packageJsonPath = require.resolve("prisma/package.json");
  const manifest = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
    bin?: Record<string, string>;
  };
  const relative = manifest.bin?.["prisma"];
  if (!relative) throw new Error("prisma's package.json declares no bin entry");
  return path.join(path.dirname(packageJsonPath), relative);
}

class StepFailed extends Error {}

async function step(
  title: string,
  hint: string,
  action: () => Promise<RunResult>,
): Promise<RunResult> {
  console.log(`\n== ${title}`);
  const result = await action();
  if (result.code !== 0) {
    throw new StepFailed(`${title} failed (exit code ${String(result.code)}). ${hint}`);
  }
  return result;
}

async function main(): Promise<void> {
  const command = parseArgs(process.argv.slice(2));
  if (!command) {
    console.error(
      "Usage: pnpm db:suite [--build-only | --tests-only | --mutate <name> | --prisma <args>]",
    );
    process.exitCode = 2;
    return;
  }
  if (command.kind === "mutate" && !(command.name in MUTATIONS)) {
    console.error(`Unknown mutation "${command.name}". Available:`);
    for (const [name, mutation] of Object.entries(MUTATIONS)) {
      console.error(`  ${name.padEnd(26)} ${mutation.description}`);
    }
    process.exitCode = 2;
    return;
  }

  const parsed = parseDatabaseEnv(process.env);
  if (!parsed.ok) {
    for (const error of parsed.errors) console.error(`FAIL  ${describeDatabaseEnvError(error)}`);
    process.exitCode = 1;
    return;
  }

  // The migration login, pointed at the scratch database. Prisma's CLI reads this variable
  // (prisma.config.ts), and a variable set here wins over .env.
  const scratchUrl = withDatabase(parsed.value.migrationUrl, SUITE_DATABASE);
  console.log(`Scratch database: ${SUITE_DATABASE} (${redactUrl(scratchUrl)}).`);
  console.log('The dev database "recon" is not touched.');

  const down = "Is the database up? (docker compose up -d --wait db)";

  if (command.kind === "mutate") {
    const mutation = MUTATIONS[command.name];
    if (!mutation) return;
    await step(`apply mutation "${command.name}": ${mutation.description}`, down, () =>
      inContainer([
        "psql",
        "-U",
        "postgres",
        "-d",
        SUITE_DATABASE,
        "-v",
        "ON_ERROR_STOP=1",
        "-q",
        "-c",
        mutation.sql,
      ]),
    );
    console.log(`\nApplied to ${SUITE_DATABASE}: ${mutation.sql}`);
    return;
  }

  if (command.kind === "prisma") {
    console.log(`\n== prisma ${command.args.join(" ")}  (against ${SUITE_DATABASE})`);
    const result = await run(process.execPath, [prismaEntryPoint(), ...command.args], {
      cwd: packageRoot,
      env: { ...process.env, MIGRATION_DATABASE_URL: scratchUrl },
    });
    console.log(`\nprisma exited with code ${String(result.code)}`);
    process.exitCode = result.code ?? 1;
    return;
  }

  if (command.kind !== "tests-only") {
    await step(`1/4 recreate ${SUITE_DATABASE}`, down, () =>
      inContainer([
        "psql",
        "-U",
        "postgres",
        "-d",
        "postgres",
        "-v",
        "ON_ERROR_STOP=1",
        "-q",
        "-c",
        `DROP DATABASE IF EXISTS ${SUITE_DATABASE}`,
        "-c",
        `CREATE DATABASE ${SUITE_DATABASE}`,
      ]),
    );
    await step("1/4 apply migration 0001 (roles and extensions, as superuser)", down, () =>
      inContainer([
        "psql",
        "-U",
        "postgres",
        "-d",
        SUITE_DATABASE,
        "-v",
        "ON_ERROR_STOP=1",
        "-q",
        "-f",
        "/docker-entrypoint-initdb.d/01-roles-and-extensions.sql",
      ]),
    );
    await step(
      "2/4 prisma migrate deploy (the Prisma-built part)",
      "Check MIGRATION_DATABASE_URL, that the first Prisma command could download its engine, and the output above.",
      () =>
        run(process.execPath, [prismaEntryPoint(), "migrate", "deploy"], {
          cwd: packageRoot,
          env: { ...process.env, MIGRATION_DATABASE_URL: scratchUrl },
        }),
    );
    await step("3/4 load the seed (db-kit/migrations/seed_dev.sql, as recon_owner)", down, () =>
      inContainer([
        "bash",
        "-c",
        `(echo "SET ROLE recon_owner;"; cat /db-kit/migrations/seed_dev.sql) | psql -U postgres -d ${SUITE_DATABASE} -v ON_ERROR_STOP=1 -q`,
      ]),
    );
  }

  if (command.kind === "build-only") {
    console.log(
      `\nBuilt. ${SUITE_DATABASE} is left in place. Run with --tests-only to run the checks.`,
    );
    return;
  }

  console.log(
    "\n== 4/4 db-kit checks (a fresh build can be tested once: the checks insert fixtures)",
  );
  const suite = await inContainer(
    ["bash", "/db-kit/test/run_tests.sh"],
    [`SUITE_DB=${SUITE_DATABASE}`, "PGUSER=postgres"],
  );
  const verdict = judgeSuite(suite.output);
  console.log(
    verdict.ok
      ? "\nPASS  the db-kit suite passes on the Prisma-built database"
      : `\nFAIL  ${verdict.reason}`,
  );
  process.exitCode = verdict.ok ? 0 : 1;
}

main().catch((error: unknown) => {
  const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
  const message =
    error instanceof StepFailed
      ? error.message
      : missing
        ? "Could not start a command (is Docker installed and on your PATH?)."
        : error instanceof Error
          ? error.message
          : "Unknown error";
  console.error(`\nFAIL  ${message}`);
  process.exitCode = 1;
});
