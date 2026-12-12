import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Guards for the Prisma migration folders (T0.4, ADR 0004). Three copies of the schema SQL must
// never drift apart: DATA_MODEL.md section 4 (the design), db-kit/ (the kit and its 84 checks) and
// packages/db/prisma/migrations (what Prisma applies). These tests need no database.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const migrationsDir = path.join(repoRoot, "packages/db/prisma/migrations");
const read = (relative: string): string =>
  readFileSync(path.join(repoRoot, relative), "utf8").replace(/\r\n/g, "\n");

type Entry = {
  readonly folder: string;
  /** Path of the kit file whose content must appear unchanged inside the migration. */
  readonly kitFile: string;
  /** The migration number in db-kit and DATA_MODEL.md, when the file is one of those. */
  readonly number?: string;
};

// Timestamp-style names so Prisma sorts them; the last digits are ten times the db-kit number,
// which leaves room for the auth placeholder between 0002 and 0003 (DATA_MODEL.md 8.1).
const EXPECTED: readonly Entry[] = [
  { folder: "20261204000020_enums", kitFile: "db-kit/migrations/0002_enums.sql", number: "0002" },
  { folder: "20261204000025_auth_placeholder", kitFile: "db-kit/test/00_stub_auth.sql" },
  {
    folder: "20261204000030_auth_constraints",
    kitFile: "db-kit/migrations/0003_auth_constraints.sql",
    number: "0003",
  },
  {
    folder: "20261204000040_reference_tables",
    kitFile: "db-kit/migrations/0004_reference_tables.sql",
    number: "0004",
  },
  {
    folder: "20261204000050_ingestion_tables",
    kitFile: "db-kit/migrations/0005_ingestion_tables.sql",
    number: "0005",
  },
  {
    folder: "20261204000060_records",
    kitFile: "db-kit/migrations/0006_records.sql",
    number: "0006",
  },
  {
    folder: "20261204000070_matching",
    kitFile: "db-kit/migrations/0007_matching.sql",
    number: "0007",
  },
  {
    folder: "20261204000080_exceptions",
    kitFile: "db-kit/migrations/0008_exceptions.sql",
    number: "0008",
  },
  {
    folder: "20261204000090_audit_and_ops",
    kitFile: "db-kit/migrations/0009_audit_and_ops.sql",
    number: "0009",
  },
  { folder: "20261204000100_guards", kitFile: "db-kit/migrations/0010_guards.sql", number: "0010" },
  {
    folder: "20261204000110_indexes",
    kitFile: "db-kit/migrations/0011_indexes.sql",
    number: "0011",
  },
  {
    folder: "20261204000120_rls_and_grants",
    kitFile: "db-kit/migrations/0012_rls_and_grants.sql",
    number: "0012",
  },
  {
    folder: "20261204000130_ui_contract",
    kitFile: "db-kit/migrations/0013_ui_contract.sql",
    number: "0013",
  },
];

/**
 * Migrations the project wrote itself, which no kit file mirrors. They are not compared with the kit
 * or DATA_MODEL.md, so they are listed apart and checked by what they must and must not do.
 */
const PROJECT_MIGRATIONS: readonly string[] = ["20261204000140_auth_real_tables"];

/** The ```sql block under "### 4.x Migration NNNN" in DATA_MODEL.md. */
function docBlock(number: string): string {
  const doc = read("/docs/DATA_MODEL.md");
  const heading = new RegExp(`### 4\\.\\d+ Migration ${number}\\b`).exec(doc);
  if (!heading) throw new Error(`DATA_MODEL.md has no heading for migration ${number}`);
  const match = /```sql\n([\s\S]*?)\n```/.exec(doc.slice(heading.index));
  if (!match?.[1]) throw new Error(`No sql block under migration ${number} in DATA_MODEL.md`);
  return match[1];
}

const WRAPPED =
  /^(?:--[^\n]*\n)*SET ROLE recon_owner;\n-- >>> db-kit begin\n([\s\S]*)\n-- <<< db-kit end\nRESET ROLE;\n$/;

describe("migration folders", () => {
  it("hold exactly the expected migrations, in order", () => {
    const folders = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(folders).toEqual(
      [...EXPECTED.map((entry) => entry.folder), ...PROJECT_MIGRATIONS].sort(),
    );
  });

  it("declare PostgreSQL in migration_lock.toml", () => {
    expect(read("packages/db/prisma/migrations/migration_lock.toml")).toMatch(
      /^provider = "postgresql"$/m,
    );
  });

  it("sort the auth placeholder after enums and before the auth constraints (DATA_MODEL.md 8.1)", () => {
    const names = EXPECTED.map((entry) => entry.folder);
    const placeholder = names.indexOf("20261204000025_auth_placeholder");
    expect(placeholder).toBeGreaterThan(names.indexOf("20261204000020_enums"));
    expect(placeholder).toBeLessThan(names.indexOf("20261204000030_auth_constraints"));
  });
});

describe.each(EXPECTED)("$folder", ({ folder, kitFile }) => {
  const file = `packages/db/prisma/migrations/${folder}/migration.sql`;

  it("exists", () => {
    expect(existsSync(path.join(repoRoot, file))).toBe(true);
  });

  it("runs as recon_owner and puts the session back afterwards", () => {
    expect(read(file)).toMatch(WRAPPED);
  });

  it("holds the kit SQL unchanged between the markers", () => {
    const body = WRAPPED.exec(read(file))?.[1];
    expect(body?.trimEnd()).toBe(read(kitFile).trimEnd());
  });
});

describe("the auth placeholder", () => {
  const text = read("packages/db/prisma/migrations/20261204000025_auth_placeholder/migration.sql");

  it("says it is temporary and names the task that replaces it", () => {
    expect(text).toMatch(/TEMPORARY/);
    expect(text).toMatch(/Spike 3/);
  });

  it("creates the four Better Auth tables migration 0003 and later foreign keys rely on", () => {
    for (const table of ['"user"', "session", "account", "verification"]) {
      expect(text).toContain(`CREATE TABLE ${table}`);
    }
  });
});

describe("the real auth tables (T0b.3, ADR 0016 part 3C)", () => {
  const folder = "20261204000140_auth_real_tables";
  const text = read(`packages/db/prisma/migrations/${folder}/migration.sql`);
  /** The SQL without comment lines, so a comment can never satisfy or break a check. */
  const sql = text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");

  it("runs as recon_owner and puts the session back afterwards", () => {
    expect(sql.trim().startsWith("SET ROLE recon_owner;")).toBe(true);
    expect(sql.trim().endsWith("RESET ROLE;")).toBe(true);
  });

  it("sorts after the placeholder it replaces and after the last kit migration, so an applied database just gets one more", () => {
    const names = [...EXPECTED.map((entry) => entry.folder), folder];
    expect([...names].sort()).toEqual(names);
    expect(names.indexOf(folder)).toBeGreaterThan(names.indexOf("20261204000025_auth_placeholder"));
    expect(names.at(-1)).toBe(folder);
  });

  it("only alters and indexes: it never drops or recreates a table, which would lose the foreign keys of 0004 to 0013 and the grants of 0012", () => {
    expect(sql).not.toMatch(/\bDROP\b/i);
    expect(sql).not.toMatch(/\bCREATE\s+TABLE\b/i);
    expect(sql).not.toMatch(/\bGRANT\b|\bREVOKE\b/i);
    expect(sql).not.toMatch(/\bCASCADE\b/i);
  });

  it("adds the columns the generator prints and the stub lacks, as timestamptz with a default", () => {
    const added: Readonly<Record<string, readonly string[]>> = {
      session: ["createdAt", "updatedAt", "ipAddress", "userAgent"],
      account: [
        "accessToken",
        "refreshToken",
        "idToken",
        "accessTokenExpiresAt",
        "refreshTokenExpiresAt",
        "scope",
        "createdAt",
        "updatedAt",
      ],
      verification: ["createdAt", "updatedAt"],
    };
    for (const [table, names] of Object.entries(added)) {
      const block = new RegExp(`ALTER TABLE ${table}\\b([\\s\\S]*?);`).exec(sql)?.[1] ?? "";
      for (const name of names) {
        expect(block, `${table}.${name}`).toMatch(new RegExp(`ADD COLUMN "?${name}"? `));
      }
    }
    expect(sql).not.toMatch(/timestamp(?!tz)\b/i);
    expect(sql.match(/timestamptz NOT NULL DEFAULT now\(\)/g)).toHaveLength(6); // createdAt and updatedAt on three tables
  });

  it("does not touch the user table: role and isActive were already in the stub", () => {
    expect(sql).not.toMatch(/ALTER TABLE "?user"?/i);
  });

  it("creates the three indexes the generator asks for, under the names Prisma derives", () => {
    for (const name of [
      "session_userId_idx",
      "account_userId_idx",
      "verification_identifier_idx",
    ]) {
      expect(sql).toContain(`CREATE INDEX "${name}"`);
    }
  });
});

describe("the three copies of the schema SQL agree", () => {
  it.each(EXPECTED.filter((entry) => entry.number !== undefined))(
    "db-kit $number matches DATA_MODEL.md section 4",
    ({ kitFile, number }) => {
      expect(read(kitFile).trim()).toBe(docBlock(number ?? "").trim());
    },
  );

  it("db-kit 0001 matches DATA_MODEL.md section 4.1 and the Compose init script", () => {
    const kit = read("db-kit/migrations/0001_roles_and_extensions.sql").trim();
    expect(kit).toBe(docBlock("0001").trim());
    expect(kit).toBe(read("infra/postgres/init/01-roles-and-extensions.sql").trim());
  });
});

describe("the kit's test runner", () => {
  const runner = read("db-kit/test/run_tests.sh");

  it("takes its database name from SUITE_DB and defaults to recon", () => {
    expect(runner).not.toMatch(/-d recon\s/);
    expect(runner.match(/-d "\$\{SUITE_DB:-recon\}"/g)).toHaveLength(4);
  });
});
