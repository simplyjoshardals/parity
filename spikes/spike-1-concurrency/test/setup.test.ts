import { describe, expect, it } from "vitest";
import { STRATEGY_NAMES } from "../src/types.js";
import { getStrategy } from "../src/strategies/index.js";
import { splitStatements } from "../src/setup.js";

describe("splitStatements", () => {
  it("drops comment lines and splits on the semicolon that ends a line", () => {
    expect(
      splitStatements("-- a comment\nCREATE TABLE a (x int);\n\n-- more\nDROP TABLE a;\n"),
    ).toEqual(["CREATE TABLE a (x int)", "DROP TABLE a"]);
  });

  it("keeps a semicolon that is inside a line", () => {
    expect(splitStatements("SELECT 'a;b';\n")).toEqual(["SELECT 'a;b'"]);
  });
});

describe("strategy registry", () => {
  it("has one strategy per name, with a matching name", () => {
    for (const name of STRATEGY_NAMES) expect(getStrategy(name).name).toBe(name);
  });

  it("marks only the real strategy as a candidate", () => {
    expect(getStrategy("for-update-ordered").kind).toBe("candidate");
    expect(getStrategy("control-no-lock").kind).toBe("control");
    expect(getStrategy("control-unordered-locks").kind).toBe("control");
  });
});
