import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG,
  parseHarnessArgs,
  planRounds,
  splitAcrossWorkers,
  type HarnessConfig,
} from "../src/args.js";

function config(argv: string[]): HarnessConfig {
  const result = parseHarnessArgs(argv);
  if (result.kind !== "config") throw new Error(`expected a config, got ${JSON.stringify(result)}`);
  return result.config;
}

function errors(argv: string[]): readonly string[] {
  const result = parseHarnessArgs(argv);
  if (result.kind !== "error") throw new Error(`expected errors, got ${result.kind}`);
  return result.errors;
}

describe("parseHarnessArgs", () => {
  it("defaults to the acceptance run: 2, 4, 8, 16 workers, 10,000 attempts, 1,000 records, index on", () => {
    expect(config([])).toEqual(DEFAULT_CONFIG);
    expect(DEFAULT_CONFIG).toMatchObject({
      workerCounts: [2, 4, 8, 16],
      attempts: 10_000,
      pool: 1_000,
      indexOn: true,
    });
  });

  it("reads every option", () => {
    expect(
      config([
        "--strategy",
        "control-no-lock",
        "--workers",
        "3, 5",
        "--attempts",
        "900",
        "--round-size",
        "300",
        "--pool",
        "50",
        "--index",
        "off",
        "--seed",
        "7",
        "--leg",
        "settlement_to_bank",
        "--max-retries",
        "0",
        "--json",
      ]),
    ).toEqual({
      strategy: "control-no-lock",
      workerCounts: [3, 5],
      attempts: 900,
      roundSize: 300,
      pool: 50,
      indexOn: false,
      seed: 7,
      leg: "settlement_to_bank",
      maxRetries: 0,
      json: true,
      markdown: false,
    });
  });

  it.each([
    "for-update-ordered",
    "optimistic-version",
    "serializable-retry",
    "index-only",
    "advisory-lock",
    "control-unordered-locks",
    "control-no-lock",
  ])("accepts --strategy %s", (name) => {
    expect(config(["--strategy", name])).toMatchObject({ strategy: name });
  });

  it("accepts --markdown on its own, and leaves it off by default", () => {
    expect(config(["--markdown"])).toMatchObject({ markdown: true, json: false });
    expect(config([])).toMatchObject({ markdown: false });
  });

  it("answers --help", () => {
    expect(parseHarnessArgs(["--help"])).toEqual({ kind: "help" });
  });

  it("refuses an unknown option or a stray word instead of ignoring it", () => {
    expect(errors(["--wokers", "4"])).toHaveLength(1);
    expect(errors(["16"])).toHaveLength(1);
  });

  it.each([
    [["--strategy", "magic"], "--strategy"],
    [["--leg", "nowhere"], "--leg"],
    [["--index", "maybe"], "--index"],
    [["--attempts", "0"], "--attempts"],
    [["--attempts", "ten"], "--attempts"],
    [["--attempts", "1e3"], "--attempts"],
    [["--attempts", "-5"], "--attempts"],
    [["--pool", "3"], "--pool"],
    [["--pool", "100001"], "--pool"],
    [["--seed", "4294967296"], "--seed"],
    [["--max-retries", "21"], "--max-retries"],
    [["--workers", "0"], "--workers"],
    [["--workers", "65"], "--workers"],
    [["--workers", "2,,4"], "--workers"],
    [["--workers", "4,4"], "--workers"],
    [["--json", "--markdown"], "--markdown"],
  ])("rejects %j", (argv, flag) => {
    expect(errors(argv).join(" ")).toContain(flag);
  });

  it("reports every problem at once", () => {
    expect(errors(["--attempts", "x", "--pool", "1", "--index", "z"])).toHaveLength(3);
  });

  it("refuses more workers than attempts in a round", () => {
    expect(errors(["--workers", "16", "--round-size", "8"]).join(" ")).toContain("16 workers");
    expect(errors(["--workers", "16", "--attempts", "10"]).join(" ")).toContain("16 workers");
  });
});

describe("planRounds", () => {
  it("makes full rounds and one short round for the rest", () => {
    expect(planRounds(10_000, 500)).toEqual(Array.from({ length: 20 }, () => 500));
    expect(planRounds(1_100, 500)).toEqual([500, 500, 100]);
  });

  it("makes one round when the attempts fit in it", () => {
    expect(planRounds(30, 500)).toEqual([30]);
  });

  it("always adds up to the attempts", () => {
    for (const [attempts, size] of [
      [1, 1],
      [999, 7],
      [10_000, 333],
    ] as const) {
      expect(planRounds(attempts, size).reduce((a, b) => a + b, 0)).toBe(attempts);
    }
  });
});

describe("splitAcrossWorkers", () => {
  it("splits evenly and gives the remainder to the first workers", () => {
    expect(splitAcrossWorkers(500, 4)).toEqual([125, 125, 125, 125]);
    expect(splitAcrossWorkers(10, 4)).toEqual([3, 3, 2, 2]);
  });

  it("never loses an attempt", () => {
    for (const [total, workers] of [
      [500, 16],
      [499, 16],
      [16, 16],
      [17, 3],
    ] as const) {
      const parts = splitAcrossWorkers(total, workers);
      expect(parts).toHaveLength(workers);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
    }
  });
});
