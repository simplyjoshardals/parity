// Spike 3C (T0b.3): "compare generated column names with the db-kit stub", as a test. The tables here
// are built by the project's migrations (db-setup.ts): the db-kit stub, then 0003's CHECK, then
// 20261204000140_auth_real_tables. EXPECTED is what Better Auth 1.7.30's own generator (the `auth`
// package) prints for this config, copied by hand from its output (RESULT.md 3C says how to regenerate).
// Skips itself unless SPIKE_3_DATABASE_URL is set.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSpikePrismaClient, type PrismaClient } from "../src/db.js";
import { readSpikeDatabaseUrl, rebuildAuthTables } from "./db-setup.js";

const databaseUrl = readSpikeDatabaseUrl();

/** Column names the generator prints, per table. Order does not matter. */
const GENERATED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  user: [
    "id",
    "name",
    "email",
    "emailVerified",
    "image",
    "createdAt",
    "updatedAt",
    "role",
    "isActive",
  ],
  session: [
    "id",
    "expiresAt",
    "token",
    "createdAt",
    "updatedAt",
    "ipAddress",
    "userAgent",
    "userId",
  ],
  account: [
    "id",
    "accountId",
    "providerId",
    "userId",
    "accessToken",
    "refreshToken",
    "idToken",
    "accessTokenExpiresAt",
    "refreshTokenExpiresAt",
    "scope",
    "password",
    "createdAt",
    "updatedAt",
  ],
  verification: ["id", "identifier", "value", "expiresAt", "createdAt", "updatedAt"],
};

type ColumnRow = {
  table_name: string;
  column_name: string;
  data_type: string;
  is_nullable: string;
  column_default: string | null;
};

describe.skipIf(databaseUrl === undefined)(
  "the migrated tables against Better Auth's generated schema",
  () => {
    let prisma: PrismaClient;
    let columns: ColumnRow[];

    beforeAll(async () => {
      prisma = createSpikePrismaClient(databaseUrl ?? "");
      await rebuildAuthTables(prisma);
      columns = await prisma.$queryRawUnsafe<ColumnRow[]>(
        `SELECT table_name, column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name IN ('user','session','account','verification')`,
      );
    });

    afterAll(async () => {
      await prisma.$disconnect();
    });

    const columnsOf = (table: string) => columns.filter((row) => row.table_name === table);
    const column = (table: string, name: string): ColumnRow => {
      const found = columnsOf(table).find((row) => row.column_name === name);
      if (!found) throw new Error(`no column ${table}.${name}`);
      return found;
    };

    it.each(Object.keys(GENERATED_COLUMNS))(
      "%s has exactly the generated columns, none missing and none extra",
      (table) => {
        expect(
          columnsOf(table)
            .map((row) => row.column_name)
            .sort(),
        ).toEqual([...(GENERATED_COLUMNS[table] ?? [])].sort());
      },
    );

    it("every timestamp is timestamptz, like the rest of the database", () => {
      const timestamps = columns.filter((row) => row.data_type.startsWith("timestamp"));
      expect(timestamps.length).toBe(12); // user 2, session 3, account 4, verification 3
      for (const row of timestamps)
        expect(row.data_type, `${row.table_name}.${row.column_name}`).toBe(
          "timestamp with time zone",
        );
    });

    it("createdAt and updatedAt have a database default on all four tables (the db-kit suite inserts a user without them)", () => {
      for (const table of Object.keys(GENERATED_COLUMNS)) {
        for (const name of ["createdAt", "updatedAt"]) {
          expect(column(table, name).column_default, `${table}.${name}`).toMatch(/now\(\)/);
          expect(column(table, name).is_nullable).toBe("NO");
        }
      }
    });

    it("role and isActive keep the stub's defaults, which are the field defaults in auth.ts", () => {
      expect(column("user", "role")).toMatchObject({
        is_nullable: "NO",
        column_default: "'VIEWER'::text",
      });
      expect(column("user", "isActive")).toMatchObject({
        is_nullable: "NO",
        column_default: "true",
      });
    });

    it("has the three indexes the generator asks for, under the names Prisma derives", async () => {
      const rows = await prisma.$queryRawUnsafe<{ indexname: string }[]>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()`,
      );
      const names = rows.map((row) => row.indexname);
      for (const expected of [
        "session_userId_idx",
        "account_userId_idx",
        "verification_identifier_idx",
        "user_email_key",
        "session_token_key",
      ]) {
        expect(names, expected).toContain(expected);
      }
    });

    it("keeps the foreign keys without ON DELETE CASCADE (users are deactivated, never deleted)", async () => {
      const rows = await prisma.$queryRawUnsafe<{ constraint_name: string; delete_rule: string }[]>(
        `SELECT constraint_name, delete_rule FROM information_schema.referential_constraints WHERE constraint_schema = current_schema()`,
      );
      expect(rows.map((row) => row.constraint_name).sort()).toEqual([
        "account_userId_fkey",
        "session_userId_fkey",
      ]);
      for (const row of rows) expect(row.delete_rule, row.constraint_name).toBe("NO ACTION");
    });
  },
);
