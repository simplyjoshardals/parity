import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

// These tests pin the architecture rules in ARCHITECTURE.md section 3 (rules 1 and 5).
// They lint virtual files against the real root config, so if someone loosens a rule
// in eslint.config.mjs, a test here fails.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfigFile: path.join(repoRoot, "eslint.config.mjs"),
});

async function boundaryViolations(file: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: path.join(repoRoot, file) });
  if (!result) throw new Error(`ESLint returned no result for ${file}`);
  const ignored = result.messages.find((m) => m.message.startsWith("File ignored"));
  if (ignored) throw new Error(`${file} is ignored by ESLint, so this test proves nothing`);
  return result.messages
    .filter((m) => m.ruleId === "no-restricted-imports" || m.ruleId === "no-restricted-syntax")
    .map((m) => m.message);
}

const WEB = "apps/web/src/example.ts";
const WEB_ICON = "apps/web/components/icons/Icon.tsx";
const DOMAIN = "packages/domain/src/example.ts";
const DB = "packages/db/src/example.ts";
const API = "apps/api/src/example.ts";

// The first ESLint run loads the config and typescript-eslint. On a Windows machine with Docker
// running it took 11 seconds, which tripped Vitest's 5 second default for the first test. Pay that
// cost here, in a hook with its own generous timeout, so no individual test pays it.
beforeAll(async () => {
  await boundaryViolations(WEB, "export {};");
}, 60_000);

describe("apps/web may import only @parity/contracts (rule 5)", () => {
  it.each([
    ["db by name", 'import { x } from "@parity/db";'],
    ["db subpath", 'import { x } from "@parity/db/client";'],
    ["application by name", 'import { x } from "@parity/application";'],
    ["domain by name", 'import { x } from "@parity/domain";'],
    ["api app", 'import { x } from "@parity/api";'],
    ["a type-only import", 'import type { X } from "@parity/domain";'],
    ["a re-export", 'export { x } from "@parity/db";'],
    ["a dynamic import", 'const m = await import("@parity/db");'],
    ["db by relative path", 'import { x } from "../../../packages/db/src/index.js";'],
    ["domain by relative path", 'import { x } from "../../../packages/domain";'],
    ["api by relative path", 'import { x } from "../../../apps/api/src/index.js";'],
    ["db by dynamic relative path", 'const m = await import("../../../packages/db");'],
  ])("rejects %s", async (_label, code) => {
    expect(await boundaryViolations(WEB, code)).not.toEqual([]);
  });

  it.each([
    ["contracts by name", 'import { x } from "@parity/contracts";'],
    ["contracts subpath", 'import { x } from "@parity/contracts/errors";'],
    ["a type from contracts", 'import type { X } from "@parity/contracts";'],
    ["its own files", 'import { x } from "./local.js";'],
    ["its own parent folders", 'import { x } from "../lib/thing.js";'],
    ["an npm package", 'import { x } from "zod";'],
    ["a dynamic import of contracts", 'const m = await import("@parity/contracts");'],
    ["a dynamic import of its own file", 'const m = await import("./local.js");'],
  ])("allows %s", async (_label, code) => {
    expect(await boundaryViolations(WEB, code)).toEqual([]);
  });

  it("lists no forbidden workspace package in its package.json", () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, "apps/web/package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    const declared = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
    ].filter((name) => name.startsWith("@parity/"));
    expect(declared.every((name) => name === "@parity/contracts")).toBe(true);
  });
});

describe("apps/web imports Phosphor only in components/icons/Icon.tsx (DESIGN.md section 9)", () => {
  it.each([
    ["the package", 'import { Bank } from "@phosphor-icons/react";'],
    ["the ssr entry", 'import { Bank } from "@phosphor-icons/react/ssr";'],
    ["a dynamic import", 'const m = await import("@phosphor-icons/react");'],
  ])("rejects %s anywhere else in the web app", async (_label, code) => {
    expect(await boundaryViolations(WEB, code)).not.toEqual([]);
  });

  it("allows the wrapper to import it", async () => {
    expect(
      await boundaryViolations(WEB_ICON, 'import { Bank } from "@phosphor-icons/react/ssr";'),
    ).toEqual([]);
  });

  it("still applies the contracts-only rule inside the wrapper", async () => {
    expect(await boundaryViolations(WEB_ICON, 'import { x } from "@parity/db";')).not.toEqual([]);
  });
});

describe("domain imports nothing from other workspace packages (rule 1)", () => {
  it.each([
    ["contracts", 'import { x } from "@parity/contracts";'],
    ["db", 'import { x } from "@parity/db";'],
    ["application", 'import { x } from "@parity/application";'],
    ["a sibling package by relative path", 'import { x } from "../../../packages/contracts/src";'],
    ["a dynamic import of a sibling", 'const m = await import("@parity/db");'],
  ])("rejects %s", async (_label, code) => {
    expect(await boundaryViolations(DOMAIN, code)).not.toEqual([]);
  });

  it.each([
    ["its own files", 'import { x } from "./money.js";'],
    ["an npm package", 'import { x } from "decimal.js";'],
  ])("allows %s", async (_label, code) => {
    expect(await boundaryViolations(DOMAIN, code)).toEqual([]);
  });
});

describe("packages never import apps", () => {
  it.each([
    ["web by name", DB, 'import { x } from "@parity/web";'],
    ["api by name", DB, 'import { x } from "@parity/api";'],
    ["worker by relative path", DB, 'import { x } from "../../../apps/worker/src/index.js";'],
    ["a dynamic import of an app", DB, 'const m = await import("@parity/web");'],
    ["api from domain (domain keeps both rules)", DOMAIN, 'import { x } from "@parity/api";'],
  ])("rejects %s", async (_label, file, code) => {
    expect(await boundaryViolations(file, code)).not.toEqual([]);
  });
});

describe("rules are not broader than the architecture", () => {
  it.each([
    ["api imports application", API, 'import { x } from "@parity/application";'],
    ["api imports contracts", API, 'import { x } from "@parity/contracts";'],
    ["db imports domain", DB, 'import { x } from "@parity/domain";'],
  ])("allows %s", async (_label, file, code) => {
    expect(await boundaryViolations(file, code)).toEqual([]);
  });
});
