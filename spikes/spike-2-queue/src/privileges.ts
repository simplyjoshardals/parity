// Spike 2C (T0b.11): the privileged-migration plan for pg-boss, as code that a test runs.
//
// Who does what (the result of probing, see RESULT.md part 2C):
//   1. INFRASTRUCTURE, once, as a superuser: `CREATE SCHEMA pgboss AUTHORIZATION recon_owner`.
//      This is the only step that needs more than recon_owner. pg-boss's own CREATE SCHEMA needs
//      CREATE on the database, so pg-boss runs with createSchema false (src/queue.ts).
//   2. MIGRATION, as recon_owner: pg-boss installs its tables and functions, then the queues are
//      created, then the grants below are applied. Everything ends up owned by recon_owner.
//   3. RUNTIME, as recon_api and recon_worker: data changes only, never DDL.
//
// The grant lists are the smallest sets that passed when probed one denial at a time, with the
// Postgres log naming each missing privilege. Nothing here is guessed: remove a line and a test
// in test/spike-2c.db.test.ts fails.
import type { PrismaClient } from "./db.js";
import { createSpikePrismaClient } from "./db.js";
import { BOSS_SCHEMA, createBossForMode, startBoss, type QueueSpec } from "./queue.js";
import { ROLE_GROUPS, withSessionRole } from "./roles-env.js";

export type RuntimeGroup = "recon_api" | "recon_worker";
export type TablePrivilege = "SELECT" | "INSERT" | "UPDATE" | "DELETE";

export interface TableGrant {
  readonly role: RuntimeGroup;
  readonly privileges: readonly TablePrivilege[];
  /** Table names inside the pgboss schema. Constants of this package, never input. */
  readonly tables: readonly string[];
}

/** Every runtime role may look inside the schema. USAGE is not CREATE: it allows no DDL. */
export const SCHEMA_USAGE_ROLES: readonly RuntimeGroup[] = ["recon_api", "recon_worker"];

export const PGBOSS_TABLE_GRANTS: readonly TableGrant[] = [
  // API (send-only): look up the queue, insert a job. INSERT ... RETURNING also needs SELECT.
  { role: "recon_api", privileges: ["SELECT"], tables: ["version", "queue"] },
  { role: "recon_api", privileges: ["SELECT", "INSERT"], tables: ["job", "job_common"] },
  // start() registers the instance and trims old rows, even with supervision off.
  {
    role: "recon_api",
    privileges: ["SELECT", "INSERT", "UPDATE", "DELETE"],
    tables: ["instance"],
  },
  // Worker: runs jobs and supervises. No INSERT or DELETE on queue or version: it only updates the
  // counts and the claim timestamps it keeps there.
  { role: "recon_worker", privileges: ["SELECT", "UPDATE"], tables: ["queue", "version"] },
  {
    role: "recon_worker",
    privileges: ["SELECT", "INSERT", "UPDATE", "DELETE"],
    tables: ["job", "job_common", "job_dependency", "instance"],
  },
];

/** The statements the owner runs after the install. Built from the lists above, never typed twice. */
export function buildGrantStatements(): string[] {
  const statements = [`GRANT USAGE ON SCHEMA ${BOSS_SCHEMA} TO ${SCHEMA_USAGE_ROLES.join(", ")}`];
  for (const grant of PGBOSS_TABLE_GRANTS) {
    const tables = grant.tables.map((table) => `${BOSS_SCHEMA}.${table}`).join(", ");
    statements.push(`GRANT ${grant.privileges.join(", ")} ON ${tables} TO ${grant.role}`);
  }
  return statements;
}

export interface ProvisionParams {
  /** A superuser client: only for step 1 (the schema). */
  readonly superuser: PrismaClient;
  /** The recon_owner_login URL. */
  readonly ownerUrl: string;
  readonly queues: readonly QueueSpec[];
}

export interface ProvisionResult {
  /** Every 'error' event the install emitted. A clean install leaves this empty. */
  readonly errors: readonly Error[];
}

/**
 * Rebuilds the pgboss schema from nothing, the way the real migration would: infrastructure makes
 * the schema, the owner installs pg-boss, creates the queues and grants. Drops whatever was there.
 */
export async function provisionPgBoss(params: ProvisionParams): Promise<ProvisionResult> {
  await params.superuser.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${BOSS_SCHEMA} CASCADE`);
  await params.superuser.$executeRawUnsafe(
    `CREATE SCHEMA ${BOSS_SCHEMA} AUTHORIZATION ${ROLE_GROUPS.owner}`,
  );

  const ownerSession = withSessionRole(params.ownerUrl, ROLE_GROUPS.owner);
  const handle = createBossForMode("provision", ownerSession, {
    applicationName: "spike2-provision",
  });
  const owner = createSpikePrismaClient(ownerSession, 1, "spike2-provision-sql");
  try {
    await startBoss(handle.boss, params.queues);
    for (const statement of buildGrantStatements()) await owner.$executeRawUnsafe(statement);
  } finally {
    await handle.boss.stop({ graceful: false });
    await owner.$disconnect();
  }
  return { errors: handle.errors };
}

// ---------------------------------------------------------------------------------------------
// Looking at what a login can do. Catalog functions answer "may it"; trySql answers "does it".
// ---------------------------------------------------------------------------------------------

export interface LoginFacts {
  readonly canCreateInDatabase: boolean;
  readonly canCreateInBossSchema: boolean;
  readonly canCreateInPublic: boolean;
  readonly canUseBossSchema: boolean;
}

export async function loginFacts(superuser: PrismaClient, login: string): Promise<LoginFacts> {
  const rows = await superuser.$queryRaw<
    { db_create: boolean; boss_create: boolean; public_create: boolean; boss_usage: boolean }[]
  >`
    SELECT has_database_privilege(${login}, current_database(), 'CREATE') AS db_create,
           has_schema_privilege(${login}, ${BOSS_SCHEMA}, 'CREATE') AS boss_create,
           has_schema_privilege(${login}, 'public', 'CREATE') AS public_create,
           has_schema_privilege(${login}, ${BOSS_SCHEMA}, 'USAGE') AS boss_usage`;
  const row = rows[0];
  if (row === undefined) throw new Error("the catalog query returned no row");
  return {
    canCreateInDatabase: row.db_create,
    canCreateInBossSchema: row.boss_create,
    canCreateInPublic: row.public_create,
    canUseBossSchema: row.boss_usage,
  };
}

/** Who owns the pgboss tables and functions. After a correct install this is one name. */
export async function bossObjectOwners(superuser: PrismaClient): Promise<string[]> {
  const rows = await superuser.$queryRaw<{ owner: string }[]>`
    SELECT DISTINCT pg_get_userbyid(c.relowner)::text AS owner
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ${BOSS_SCHEMA} AND c.relkind IN ('r', 'p')
    UNION
    SELECT DISTINCT pg_get_userbyid(p.proowner)::text
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = ${BOSS_SCHEMA}`;
  return rows.map((row) => row.owner).sort();
}

export type SqlAttempt =
  { readonly ok: true } | { readonly ok: false; readonly sqlState: string | null };

/** The SQLSTATE of a failed Prisma raw query (42501 is "permission denied"), or null. */
export function sqlStateOf(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const meta = (error as { meta?: unknown }).meta;
  if (typeof meta !== "object" || meta === null) return null;
  const adapterError = (meta as { driverAdapterError?: unknown }).driverAdapterError;
  if (typeof adapterError !== "object" || adapterError === null) return null;
  const cause = (adapterError as { cause?: unknown }).cause;
  if (typeof cause !== "object" || cause === null) return null;
  const code = (cause as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

export const PERMISSION_DENIED = "42501";

/** Runs one statement as whoever the client logs in as, and reports the outcome. Test use only. */
export async function trySql(prisma: PrismaClient, statement: string): Promise<SqlAttempt> {
  try {
    await prisma.$executeRawUnsafe(statement);
    return { ok: true };
  } catch (error) {
    return { ok: false, sqlState: sqlStateOf(error) };
  }
}
