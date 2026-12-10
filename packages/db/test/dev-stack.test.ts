import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Static guards for the T0.2 dev database. They need no Docker. The behavioural checks live in
// infra/postgres/verify/verify.sh (pnpm db:verify), which needs the running container.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (relative: string): string =>
  readFileSync(path.join(repoRoot, relative), "utf8").replace(/\r\n/g, "\n");

const initSql = read("infra/postgres/init/01-roles-and-extensions.sql");
const loginScript = read("infra/postgres/init/02-dev-login-roles.sh");
const compose = read("docker-compose.yml");
const envExample = read(".env.example");

/** The first ```sql block after the "4.1 Migration 0001" heading in DATA_MODEL.md. */
function migration0001FromDocs(): string {
  const doc = read("/docs/DATA_MODEL.md");
  const heading = doc.indexOf("### 4.1 Migration 0001");
  if (heading === -1) throw new Error("DATA_MODEL.md has no '4.1 Migration 0001' heading");
  const match = /```sql\n([\s\S]*?)\n```/.exec(doc.slice(heading));
  if (!match?.[1]) throw new Error("No sql block under '4.1 Migration 0001' in DATA_MODEL.md");
  return match[1];
}

function passwordVariables(text: string): string[] {
  return [...new Set(text.match(/\b(?:POSTGRES|RECON_[A-Z]+)_PASSWORD\b/g) ?? [])];
}

describe("migration 0001 copy", () => {
  it("matches the SQL in DATA_MODEL.md section 4.1 exactly", () => {
    expect(initSql.trim()).toBe(migration0001FromDocs().trim());
  });

  it("creates the four group roles as NOLOGIN (db-kit and its checks assume this)", () => {
    for (const role of ["recon_owner", "recon_api", "recon_worker", "recon_readonly"]) {
      expect(initSql).toMatch(new RegExp(`CREATE ROLE ${role}\\s+NOLOGIN`));
    }
  });
});

describe("passwords and secrets", () => {
  const used = passwordVariables(loginScript + compose);

  it("finds the five password variables this stack uses", () => {
    expect(used.sort()).toEqual([
      "POSTGRES_PASSWORD",
      "RECON_API_PASSWORD",
      "RECON_OWNER_PASSWORD",
      "RECON_READONLY_PASSWORD",
      "RECON_WORKER_PASSWORD",
    ]);
  });

  it.each(used)("%s is listed in .env.example", (name) => {
    expect(envExample).toMatch(new RegExp(`^${name}=`, "m"));
  });

  it.each(used)(
    "%s is required by docker-compose.yml, so a blank one cannot start the stack",
    (name) => {
      expect(compose).toMatch(new RegExp(`${name}: \\$\\{${name}:\\?`));
    },
  );

  it("holds only obvious placeholders in .env.example", () => {
    const values = [...envExample.matchAll(/^[A-Z_]+_PASSWORD=(.*)$/gm)].map((m) => m[1]);
    expect(values.length).toBeGreaterThan(0);
    expect(values.every((value) => value?.startsWith("change-me"))).toBe(true);
  });
});

describe("compose settings this slice depends on", () => {
  it("publishes the database on loopback only", () => {
    expect(compose).toMatch(/- "127\.0\.0\.1:\$\{DB_PORT:-5432\}:5432"/);
  });

  it("checks health over TCP so the temporary init server does not count as ready", () => {
    expect(compose).toMatch(/pg_isready -h 127\.0\.0\.1/);
  });

  it("uses PostgreSQL 17, as BUILD_PLAN T0.2 specifies", () => {
    expect(compose).toMatch(/image: postgres:17\b/);
  });

  it("mounts db-kit read-only, because pnpm db:suite runs the suite inside the container", () => {
    expect(compose).toMatch(/\.\/db-kit:\/db-kit:ro/);
  });

  it("mounts the init scripts read-only", () => {
    expect(compose).toMatch(/\.\/infra\/postgres\/init:\/docker-entrypoint-initdb\.d:ro/);
  });
});

describe("line endings", () => {
  it("forces LF for shell and SQL files, which run inside Linux containers", () => {
    const attributes = read(".gitattributes");
    expect(attributes).toMatch(/^\*\.sh\s+text eol=lf/m);
    expect(attributes).toMatch(/^\*\.sql\s+text eol=lf/m);
  });
});
