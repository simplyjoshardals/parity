import { devRoutesEnabled } from "../dev";

// Mock mode (T0.14, ADR 0014). Pure rules, no process.env, so the test can pass any string.

export const API_MODES = ["real", "mock"] as const;
export type ApiMode = (typeof API_MODES)[number];

// FRONTEND_ARCHITECTURE.md 11.1 lists three more (conflict, offline, forbidden). They arrive with
// the first screen that needs them.
export const MOCK_SCENARIOS = ["ok", "empty", "error", "slow"] as const;
export type MockScenario = (typeof MOCK_SCENARIOS)[number];

export const DEFAULT_SCENARIO: MockScenario = "ok";
/** The query parameter a developer types, and the request header `proxy.ts` turns it into. */
export const SCENARIO_PARAM = "scenario";
export const SCENARIO_HEADER = "x-mock-scenario";

/**
 * `API_MODE`: unset or empty is `real`. Throws on a value nobody meant, and on `mock` outside
 * development and test: a reconciliation tool must never show invented money. It is a setup bug,
 * like a bad `API_INTERNAL_URL`, so it throws instead of returning a result.
 */
export function parseApiMode(value: string | undefined, nodeEnv: string | undefined): ApiMode {
  if (value === undefined || value === "" || value === "real") return "real";
  if (value !== "mock") throw new Error(`API_MODE must be "real" or "mock", not "${value}".`);
  if (!devRoutesEnabled(nodeEnv)) {
    throw new Error("API_MODE=mock is refused unless NODE_ENV is development or test.");
  }
  return "mock";
}

export type ScenarioResult =
  | { readonly ok: true; readonly scenario: MockScenario }
  | { readonly ok: false; readonly received: string; readonly allowed: readonly MockScenario[] };

/** A missing or empty value is the default scenario. Anything else must match exactly. */
export function parseScenario(value: string | null | undefined): ScenarioResult {
  if (value === null || value === undefined || value === "") {
    return { ok: true, scenario: DEFAULT_SCENARIO };
  }
  const scenario = MOCK_SCENARIOS.find((candidate) => candidate === value);
  return scenario
    ? { ok: true, scenario }
    : { ok: false, received: value, allowed: MOCK_SCENARIOS };
}
