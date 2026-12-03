import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

// Architecture boundaries (ARCHITECTURE.md section 3, rules 1 and 5).
//
// ESLint replaces the `no-restricted-imports` options of a later matching block instead of
// merging them, so every block below lists the full set of patterns for its files.
// Each rule blocks both the package name (@parity/db) and a relative path into the
// package folder (../../packages/db), because a relative path would skip the name check.
// tools/lint/boundaries.test.ts proves each rule fires; keep the two in step.
//
// Known limit: these are string checks, not path resolution. A relative import is caught when
// its text spells `packages/` or `apps/` (../../../packages/db). One that climbs out of a
// folder without naming it (../../api from inside apps/web) is not. See docs/adr/0001.

const apps = [
  "@parity/web",
  "@parity/api",
  "@parity/worker",
  "@parity/simulator-cli",
  "**/apps/*",
  "**/apps/*/**",
];

/** packages/* may never depend on apps/*. Dependencies point from apps to packages. */
const noAppsFromPackages = {
  group: apps,
  message: "packages/* must not import from apps/*. Dependencies point from apps to packages.",
};

/** Rule 1: domain imports nothing from other workspace packages. */
const domainIsIsolated = {
  group: [
    "@parity/*",
    "**/packages/*",
    "**/packages/*/**",
    "!**/packages/domain",
    "!**/packages/domain/**",
  ],
  message: "domain imports nothing from other workspace packages (ARCHITECTURE.md rule 1).",
};

/** Rule 5: apps/web may import only packages/contracts, and never another app. */
const webOnlySeesContracts = [
  {
    group: ["@parity/*", "!@parity/contracts", "!@parity/contracts/*"],
    message: "apps/web may import only @parity/contracts (ARCHITECTURE.md rule 5).",
  },
  {
    group: [
      "**/packages/*",
      "**/packages/*/**",
      "!**/packages/contracts",
      "!**/packages/contracts/**",
    ],
    message: "apps/web may import only packages/contracts (ARCHITECTURE.md rule 5).",
  },
  {
    group: ["**/apps/api", "**/apps/api/**", "**/apps/worker", "**/apps/worker/**"],
    message: "apps/web must not import other apps (ARCHITECTURE.md rule 5).",
  },
];

// `no-restricted-imports` ignores dynamic `import("...")`, so the same boundaries are repeated
// as syntax selectors. esquery regexes cannot contain a slash, so \x2f stands in for "/".
const dynamic = (regex, message) => ({
  selector: `ImportExpression > Literal[value=/${regex}/]`,
  message,
});

const dynamicNoApps = dynamic(
  "^@parity\\x2f(web|api|worker|simulator-cli)($|\\x2f)|(^|\\x2f)apps\\x2f",
  "packages/* must not import from apps/*.",
);
const dynamicDomain = dynamic(
  "^@parity\\x2f|(^|\\x2f)packages\\x2f(?!domain($|\\x2f))",
  "domain imports nothing from other workspace packages (ARCHITECTURE.md rule 1).",
);
const dynamicWeb = dynamic(
  "^@parity\\x2f(?!contracts($|\\x2f))|(^|\\x2f)packages\\x2f(?!contracts($|\\x2f))|(^|\\x2f)apps\\x2f(api|worker)($|\\x2f)",
  "apps/web may import only packages/contracts (ARCHITECTURE.md rule 5).",
);

const restrict = (patterns, ...dynamicImports) => ({
  "no-restricted-imports": ["error", { patterns }],
  "no-restricted-syntax": ["error", ...dynamicImports],
});

export default defineConfig(
  globalIgnores(["**/dist/**", "**/.next/**", "**/coverage/**"]),
  js.configs.recommended,
  tseslint.configs.recommended,
  prettier,
  {
    files: ["packages/**/*.{ts,mts,tsx}"],
    rules: restrict([noAppsFromPackages], dynamicNoApps),
  },
  {
    files: ["packages/domain/**/*.{ts,mts,tsx}"],
    rules: restrict([noAppsFromPackages, domainIsIsolated], dynamicNoApps, dynamicDomain),
  },
  {
    files: ["apps/web/**/*.{js,jsx,mjs,ts,mts,tsx}"],
    rules: restrict(webOnlySeesContracts, dynamicWeb),
  },
);
