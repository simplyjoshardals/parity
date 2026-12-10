import { describe, expect, it } from "vitest";
import { MOCK_SCENARIOS, parseApiMode, parseScenario } from "../lib/api/mode";

describe("parseApiMode", () => {
  it.each([undefined, "", "real"])("treats %j as real", (value) => {
    expect(parseApiMode(value, "development")).toBe("real");
  });

  it.each(["production", undefined])("keeps real working when NODE_ENV is %s", (env) => {
    expect(parseApiMode("real", env)).toBe("real");
    expect(parseApiMode(undefined, env)).toBe("real");
  });

  it.each(["development", "test"])("allows mock in %s", (env) => {
    expect(parseApiMode("mock", env)).toBe("mock");
  });

  it.each(["production", undefined, "staging"])("refuses mock when NODE_ENV is %s", (env) => {
    expect(() => parseApiMode("mock", env)).toThrow("refused");
  });

  it.each(["Mock", "MOCK", "mcok", " mock", "true", "1"])("refuses the value %j", (value) => {
    expect(() => parseApiMode(value, "development")).toThrow('API_MODE must be "real" or "mock"');
  });
});

describe("parseScenario", () => {
  it.each([undefined, null, ""])("uses ok for %j", (value) => {
    expect(parseScenario(value)).toEqual({ ok: true, scenario: "ok" });
  });

  it.each(MOCK_SCENARIOS)("accepts %s", (scenario) => {
    expect(parseScenario(scenario)).toEqual({ ok: true, scenario });
  });

  it.each(["erorr", "OK", "Slow", " ok", "conflict", "__proto__", "toString"])(
    "rejects %j and says what it received and what is allowed",
    (value) => {
      expect(parseScenario(value)).toEqual({
        ok: false,
        received: value,
        allowed: ["ok", "empty", "error", "slow"],
      });
    },
  );
});
