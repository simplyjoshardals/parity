// Acceptance check for T0.3. Run it with `pnpm db:check` while the database is up.
// It connects through Prisma and the pg adapter, once with each URL, and proves the logins have
// the privileges they should and no more. Prints PASS or FAIL per check; exits 1 if any fails.
// Passwords are never printed.

import type { PrismaClient } from "../src/client.js";
import { createPrismaClient } from "../src/client.js";
import {
  classifyDatabaseError,
  describeDatabaseEnvError,
  parseDatabaseEnv,
  redactUrl,
} from "../src/database-env.js";

let passed = 0;
let failed = 0;

function report(ok: boolean, name: string, detail?: string): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (detail) console.log(`        ${detail}`);
}

type RoleFacts = {
  readonly username: string;
  readonly isApi: boolean;
  readonly isOwner: boolean;
  readonly isSuperuser: boolean;
  readonly bypassesRls: boolean;
};

// Group-role names (not login names) so the check also holds for production logins.
async function readRoleFacts(prisma: PrismaClient): Promise<RoleFacts> {
  const rows = await prisma.$queryRaw<
    {
      username: string;
      is_api: boolean;
      is_owner: boolean;
      is_super: boolean;
      bypass_rls: boolean;
    }[]
  >`SELECT current_user::text AS username,
           pg_has_role(current_user, 'recon_api', 'MEMBER') AS is_api,
           pg_has_role(current_user, 'recon_owner', 'MEMBER') AS is_owner,
           r.rolsuper AS is_super,
           r.rolbypassrls AS bypass_rls
    FROM pg_roles r
    WHERE r.rolname = current_user`;
  const row = rows[0];
  if (!row) throw new Error("current_user was not found in pg_roles");
  return {
    username: row.username,
    isApi: row.is_api,
    isOwner: row.is_owner,
    isSuperuser: row.is_super,
    bypassesRls: row.bypass_rls,
  };
}

/** Connects with `url` and returns the role facts, or reports why it could not. */
async function connect(
  title: string,
  url: string,
  prisma: PrismaClient,
): Promise<RoleFacts | undefined> {
  try {
    const facts = await readRoleFacts(prisma);
    report(true, `${title} connects`, `as ${redactUrl(url)}`);
    return facts;
  } catch (error) {
    const failure = classifyDatabaseError(error);
    report(false, `${title} connects`, `${failure.kind}: ${failure.message}`);
    return undefined;
  }
}

async function checkRuntime(url: string): Promise<void> {
  console.log("== runtime connection (DATABASE_URL)");
  const prisma = createPrismaClient(url);
  try {
    const facts = await connect("DATABASE_URL", url, prisma);
    if (!facts) return;
    report(facts.isApi, "it is a member of recon_api", `connected as ${facts.username}`);
    report(!facts.isOwner, "it is NOT a member of recon_owner");
    report(
      !facts.isSuperuser && !facts.bypassesRls,
      "it is not a superuser and does not bypass RLS",
    );

    // Least privilege end to end: the app's login must not be able to create tables.
    // The statement is a constant, so nothing user-supplied reaches the database.
    try {
      await prisma.$executeRawUnsafe("CREATE TABLE public.check_connection_denied (id int)");
      await prisma.$executeRawUnsafe("DROP TABLE public.check_connection_denied");
      report(false, "it cannot create a table in public", "the CREATE TABLE succeeded");
    } catch (error) {
      const failure = classifyDatabaseError(error);
      const denied = failure.kind === "permission_denied";
      report(denied, "it cannot create a table in public", denied ? undefined : failure.message);
    }
  } finally {
    await prisma.$disconnect();
  }
}

async function checkMigration(url: string): Promise<void> {
  console.log("== migration connection (MIGRATION_DATABASE_URL)");
  const prisma = createPrismaClient(url);
  try {
    const facts = await connect("MIGRATION_DATABASE_URL", url, prisma);
    if (!facts) return;
    report(facts.isOwner, "it is a member of recon_owner", `connected as ${facts.username}`);
    report(!facts.isSuperuser, "it is not a superuser");

    // The pattern T0.4 relies on: log in as the owner login, then act as recon_owner so new
    // objects belong to recon_owner. SET LOCAL lasts for one transaction, so it cannot leak into
    // another pooled connection.
    try {
      const acting = await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL ROLE recon_owner");
        const rows = await tx.$queryRaw<
          { username: string }[]
        >`SELECT current_user::text AS username`;
        return rows[0]?.username;
      });
      report(acting === "recon_owner", "SET ROLE recon_owner works", `acting as ${acting}`);
    } catch (error) {
      const failure = classifyDatabaseError(error);
      report(false, "SET ROLE recon_owner works", `${failure.kind}: ${failure.message}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

const parsed = parseDatabaseEnv(process.env);
if (!parsed.ok) {
  console.log("== environment");
  for (const error of parsed.errors) report(false, describeDatabaseEnvError(error));
} else {
  await checkRuntime(parsed.value.runtimeUrl);
  await checkMigration(parsed.value.migrationUrl);
}

console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
