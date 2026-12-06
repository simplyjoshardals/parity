import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Static guards for the CI workflow (T0.5, ADR 0005). They need no Docker and no YAML parser: they
// read .github/workflows/ci.yml as text, the same way dev-stack.test.ts reads docker-compose.yml.
// They cannot prove a push goes green. They stop the workflow from quietly losing a step that
// docs/prisma-drift.md ("CI rule for T0.5") says CI must run.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (relative: string): string =>
  readFileSync(path.join(repoRoot, relative), "utf8").replace(/\r\n/g, "\n");

const workflow = read(".github/workflows/ci.yml");
const rootScripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> })
  .scripts;

/** Where `needle` first appears. Fails with a readable message when it is missing. */
function position(needle: string): number {
  const index = workflow.indexOf(needle);
  if (index === -1) throw new Error(`ci.yml does not contain: ${needle}`);
  return index;
}

describe("triggers and permissions", () => {
  it("runs on every push and on pull requests", () => {
    expect(workflow).toMatch(/^on:\n {2}push:/m);
    expect(workflow).toMatch(/^ {2}pull_request:/m);
  });

  it("gives the token read access to the repository and nothing more", () => {
    expect(workflow).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(workflow).not.toMatch(/:\s*write\b/);
  });

  it("cancels a run that a newer push to the same ref has made stale", () => {
    expect(workflow).toMatch(/^concurrency:/m);
    expect(workflow).toMatch(/cancel-in-progress: true/);
  });
});

describe("supply chain", () => {
  const uses = [...workflow.matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)].map((m) => m[1] ?? "");

  it("finds the actions this workflow uses", () => {
    expect(uses.length).toBeGreaterThanOrEqual(3);
  });

  it.each(uses)("pins %s to a full commit SHA, not a movable tag", (reference) => {
    expect(reference).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });

  it("runs on a named runner image, so a runner upgrade is a reviewed change", () => {
    expect(workflow).not.toMatch(/ubuntu-latest/);
    expect(workflow).toMatch(/runs-on: ubuntu-24\.04/);
  });

  it("limits how long each of the two jobs can run", () => {
    expect([...workflow.matchAll(/^ {4}timeout-minutes: \d+$/gm)]).toHaveLength(2);
  });
});

describe("tool versions come from the repo, not from the workflow", () => {
  it("takes Node from .nvmrc", () => {
    expect(workflow).toMatch(/node-version-file: \.nvmrc/);
  });

  it("takes pnpm from the packageManager field (no `version:` input anywhere)", () => {
    expect(workflow).not.toMatch(/^\s+version:/m);
    expect(read("package.json")).toMatch(/"packageManager": "pnpm@\d+\.\d+\.\d+"/);
  });
});

describe("the static job", () => {
  const commands = [
    "pnpm install --frozen-lockfile",
    "pnpm lint",
    "pnpm -r typecheck",
    "pnpm test",
  ] as const;

  it.each(commands)("runs `%s`", (command) => {
    expect(workflow).toContain(`run: ${command}`);
  });

  it("runs them in the order a failure is cheapest to read", () => {
    const order = commands.map((command) => position(`run: ${command}`));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it.each(["lint", "typecheck", "test", "db:suite"])(
    "calls a root package.json script that exists: %s",
    (name) => {
      expect(rootScripts[name]).toBeTypeOf("string");
    },
  );
});

describe("the database job", () => {
  const diff =
    "pnpm db:suite --prisma migrate diff --from-config-datasource " +
    "--to-schema prisma/schema.prisma --exit-code";

  it("uses the repo's own Compose database, not a second Postgres definition", () => {
    expect(workflow).toContain("run: cp .env.example .env");
    expect(workflow).toContain("run: docker compose up -d --wait db");
    expect(workflow).not.toMatch(/^\s*services:/m);
    expect(workflow).not.toMatch(/image:\s*postgres/);
  });

  it("builds the scratch database, then checks drift, then runs the 84 checks", () => {
    const order = [
      position("run: docker compose up -d --wait db"),
      position("run: pnpm db:suite --build-only"),
      position(`run: ${diff}`),
      position("run: pnpm db:suite --tests-only"),
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("runs the API's database tests on the freshly seeded database, before the 84 checks insert fixtures (T0.8)", () => {
    const order = [
      position("run: pnpm db:suite --build-only"),
      position("run: pnpm test:db"),
      position("run: pnpm db:suite --tests-only"),
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(rootScripts["test:db"]).toBe("pnpm --filter @parity/db test:db");
  });

  it("makes the drift check fail the job on any difference (--exit-code)", () => {
    expect(workflow).toContain(diff);
  });

  it("never runs the Prisma commands that docs/SETUP.md forbids on this database", () => {
    expect(workflow).not.toMatch(/prisma migrate dev/);
    expect(workflow).not.toMatch(/db push/);
  });

  it("prints the database log when a step fails", () => {
    expect(workflow).toMatch(/if: failure\(\)\n\s+run: docker compose logs db/);
  });

  it("keeps passwords out of the workflow (the placeholders live in .env.example)", () => {
    expect(workflow).not.toMatch(/PASSWORD\s*[:=]/);
    expect(workflow).not.toMatch(/secrets\./);
  });
});
