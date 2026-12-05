import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Guards for packages/db/prisma/schema.prisma (T0.4). The models come from `prisma db pull` plus
// one hand edit, so the file can silently lose that edit, a credential, or a model.
// These tests need no database.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (relative: string): string =>
  readFileSync(path.join(repoRoot, relative), "utf8").replace(/\r\n/g, "\n");

const schema = read("packages/db/prisma/schema.prisma");

const migrationsDir = path.join(repoRoot, "packages/db/prisma/migrations");
const migrationSql = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => read(`packages/db/prisma/migrations/${entry.name}/migration.sql`))
  .join("\n")
  .replace(/--[^\n]*/g, "");

const tablesInSql = [...migrationSql.matchAll(/CREATE TABLE\s+"?(\w+)"?\s*\(/g)]
  .map((match) => match[1] ?? "")
  .sort();
const modelsInSchema = [...schema.matchAll(/^model (\w+) \{/gm)]
  .map((match) => match[1] ?? "")
  .sort();

describe("schema.prisma holds no secrets", () => {
  it("has no connection URL or credential anywhere", () => {
    expect(schema).not.toMatch(/postgres(ql)?:\/\//i);
    expect(schema).not.toMatch(/^\s*(url|directUrl|shadowDatabaseUrl)\s*=/m);
    expect(schema).not.toMatch(/password\s*=/i);
  });
});

describe("generator and datasource", () => {
  it("writes the client where the code imports it from", () => {
    expect(schema).toMatch(/provider\s*=\s*"prisma-client"/);
    expect(schema).toMatch(/output\s*=\s*"\.\.\/src\/generated\/prisma"/);
  });

  it("keeps the partialIndexes preview feature, without which the partial indexes are invalid", () => {
    expect(schema).toMatch(/previewFeatures\s*=\s*\[[^\]]*"partialIndexes"[^\]]*\]/);
  });

  it("targets PostgreSQL", () => {
    expect(schema).toMatch(/datasource db \{\s*provider\s*=\s*"postgresql"\s*\}/);
  });
});

describe("models match the migrations", () => {
  it("has one model for every table the migrations create, and no others", () => {
    expect(tablesInSql).toHaveLength(26);
    expect(modelsInSchema).toEqual(tablesInSql);
  });

  it("keeps every partial index (18 in the SQL, each written with where: raw)", () => {
    const indexes = [...migrationSql.matchAll(/CREATE\s+(?:UNIQUE\s+)?INDEX[^;]*;/gis)].map(
      (match) => match[0],
    );
    const partialInSql = indexes.filter((statement) => /\bWHERE\b/i.test(statement));
    const partialInSchema = schema.match(/where: raw\(/g) ?? [];
    expect(partialInSql).toHaveLength(18);
    expect(partialInSchema).toHaveLength(partialInSql.length);
  });
});

describe("the one hand edit after db pull", () => {
  it("keeps provider_sync_state a list on source_account, or validation fails with P1012", () => {
    const model = /^model source_account \{[\s\S]*?\n\}/m.exec(schema)?.[0] ?? "";
    expect(model).toMatch(/provider_sync_state\s+provider_sync_state\[\]/);
    expect(model).not.toMatch(/provider_sync_state\s+provider_sync_state\?/);
  });
});
