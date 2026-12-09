import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The web app compiles this package's source with Turbopack, which does not resolve "./x.js" to
// x.ts (ADR 0011). tsc and Vitest both accept ".js", and CI does not run `next build`, so only
// this test notices.
const source = new URL("../src/", import.meta.url);

describe("relative imports in the contracts source", () => {
  it.each(readdirSync(source))("%s names .ts files", (file) => {
    const text = readFileSync(new URL(file, source), "utf8");
    const specifiers = [...text.matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]*)"/g)].map((m) => m[1]);

    expect(specifiers.filter((specifier) => !specifier?.endsWith(".ts"))).toEqual([]);
  });
});
