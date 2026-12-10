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
    expect(folders).toEqual(EXPECTED.map((entry) => entry.folder));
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
