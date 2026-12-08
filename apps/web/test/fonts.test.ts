import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// next/font reads its options at build time, so the subsets cannot be shared in a constant and no
// code can check them at runtime. These tests read the source instead. See app/fonts.ts.
//
// Why latin-ext is guarded: the naira sign (U+20A6) lives in it. next/font keeps every subset's
// file and CSS whatever `subsets` says, so a latin-only call would not visibly break the sign. It
// would drop the preload, and the sign would arrive late and could flash in a fallback font.

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

/** The options object of every `Family({ ... })` loader call in a file, by family. */
function loaderCalls(source: string): Map<string, string> {
  const calls = new Map<string, string>();
  for (const match of source.matchAll(
    /\b(Fraunces|Source_Sans_3|Source_Code_Pro)\(\{([\s\S]*?)\}\)/g,
  )) {
    const [, family, options] = match;
    if (family !== undefined && options !== undefined) calls.set(family, options);
  }
  return calls;
}

const FAMILIES = ["Fraunces", "Source_Sans_3", "Source_Code_Pro"];

describe("the real fonts keep latin-ext", () => {
  const calls = loaderCalls(read("../app/fonts.ts"));

  it("loads all three families", () => {
    expect([...calls.keys()].sort()).toEqual([...FAMILIES].sort());
  });

  it.each(FAMILIES)('%s asks for subsets: ["latin", "latin-ext"]', (family) => {
    const options = calls.get(family) ?? "";

    // latin-ext is the subset that holds ₦, and `subsets` is what gets it preloaded.
    expect(options).toMatch(/subsets:\s*\[\s*"latin"\s*,\s*"latin-ext"\s*\]/);
  });
});
