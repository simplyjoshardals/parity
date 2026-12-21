import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { countCodeLines, countDeclarations, isCodeLine, listDeclarations } from "../src/loc.js";
import {
  BOSS_RELAY_PATH,
  ESTIMATED_MISSING_CAPABILITY_LINES,
  MAX_OWNED_CODE_RATIO,
  OUTBOX_PATH,
  PGBOSS_PATH,
  compareOwnedCode,
  type CountSpec,
} from "../src/loc-manifest.js";

const SAMPLE = `// header comment
import { a } from "./a.js";

/** Doc comment for Thing. */
export interface Thing {
  /** The id. */
  readonly id: string;
  readonly n: number;
}

export type Result =
  | { readonly ok: true }
  | { readonly ok: false };

export const LIMIT = 5;

/**
 * Adds.
 */
export async function add(a: number, b: number): Promise<number> {
  // a comment inside
  const sum = a + b;

  return sum;
}

function helper(): string {
  return \`
    SELECT 1
  \`;
}
`;

describe("isCodeLine and countCodeLines", () => {
  it("does not count blank lines or comment-only lines", () => {
    for (const line of ["", "   ", "// x", "  // x", "/* x */", "/**", " * x", " */"]) {
      expect(isCodeLine(line), JSON.stringify(line)).toBe(false);
    }
    for (const line of ["const a = 1;", "  return x; // trailing comment", "}"]) {
      expect(isCodeLine(line), JSON.stringify(line)).toBe(true);
    }
  });

  it("counts the code of a whole file, and handles CRLF", () => {
    expect(countCodeLines(SAMPLE)).toBe(18);
    expect(countCodeLines(SAMPLE.replaceAll("\n", "\r\n"))).toBe(18);
    expect(countCodeLines("")).toBe(0);
  });
});

describe("listDeclarations", () => {
  it("splits at top-level declarations and keeps the closing lines with their block", () => {
    expect(listDeclarations(SAMPLE)).toEqual([
      { name: "Thing", codeLines: 4 },
      { name: "Result", codeLines: 3 },
      { name: "LIMIT", codeLines: 1 },
      { name: "add", codeLines: 4 },
      { name: "helper", codeLines: 5 },
    ]);
  });

  it("does not give a comment above a declaration to the declaration before it", () => {
    const parts = listDeclarations("const a = 1;\n\n// about b\nconst b = {\n  x: 1,\n};\n");
    expect(parts).toEqual([
      { name: "a", codeLines: 1 },
      { name: "b", codeLines: 3 },
    ]);
  });
});

describe("countDeclarations", () => {
  it("sums the named declarations only", () => {
    const result = countDeclarations(SAMPLE, ["Thing", "add"]);
    if (!result.ok) throw new Error("expected a count");
    expect(result.total).toBe(8);
    expect(result.perName).toEqual([
      { name: "Thing", codeLines: 4 },
      { name: "add", codeLines: 4 },
    ]);
  });

  it("returns a typed error naming every missing declaration", () => {
    expect(countDeclarations(SAMPLE, ["add", "gone", "alsoGone"])).toEqual({
      ok: false,
      error: { kind: "declaration_not_found", names: ["gone", "alsoGone"] },
    });
  });

  it("counts a name that is declared twice (a type and a value) once for each", () => {
    const both = "export type A = 1;\nexport const A = 1;\n";
    const result = countDeclarations(both, ["A"]);
    expect(result.ok && result.total).toBe(2);
  });
});

describe("the real manifests", () => {
  const spikeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const count = (specs: readonly CountSpec[]): number =>
    specs.reduce((sum, spec) => {
      const source = readFileSync(path.join(spikeRoot, spec.file), "utf8");
      const result = countDeclarations(source, spec.names);
      if (!result.ok) {
        throw new Error(`${spec.file} has no ${result.error.names.join(", ")}: a rename?`);
      }
      return sum + result.total;
    }, 0);

  it("every listed declaration exists, so a rename cannot quietly drop lines", () => {
    expect(count(PGBOSS_PATH)).toBeGreaterThan(0);
    expect(count(OUTBOX_PATH)).toBeGreaterThan(0);
    expect(count(BOSS_RELAY_PATH)).toBeGreaterThan(0);
  });

  it("leaves the negative controls and test probes out of both counts", () => {
    const all = [...PGBOSS_PATH, ...OUTBOX_PATH].flatMap((spec) => spec.names);
    for (const left of ["createOrderWithUnenlistedJob", "createOrderWithUnenlistedOutbox"]) {
      expect(all).not.toContain(left);
    }
  });
});

describe("compareOwnedCode", () => {
  const estimates =
    ESTIMATED_MISSING_CAPABILITY_LINES.scheduler + ESTIMATED_MISSING_CAPABILITY_LINES.retention;

  it("adds the estimates before it applies the ratio", () => {
    const result = compareOwnedCode(300, 300);
    expect(result.outboxWithEstimatesLines).toBe(300 + estimates);
    expect(result.ratioMeasured).toBe(1);
    expect(result.ratioWithEstimates).toBeCloseTo((300 + estimates) / 300);
  });

  it("passes at exactly the limit and fails just above it", () => {
    const pgBoss = 1000;
    const atLimit = pgBoss * MAX_OWNED_CODE_RATIO - estimates;
    expect(compareOwnedCode(pgBoss, atLimit).passes).toBe(true);
    expect(compareOwnedCode(pgBoss, atLimit + 1).passes).toBe(false);
  });

  it("does not divide by zero", () => {
    const result = compareOwnedCode(0, 10);
    expect(result.ratioMeasured).toBe(Infinity);
    expect(result.passes).toBe(false);
  });
});
