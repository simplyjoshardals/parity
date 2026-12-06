import { describe, expect, it } from "vitest";
import { MoneySchema, MinorUnitsSchema } from "../src/index.js";

describe("MoneySchema", () => {
  it("accepts the contract's example", () => {
    expect(MoneySchema.parse({ minor: "970000", currency: "NGN" })).toEqual({
      minor: "970000",
      currency: "NGN",
    });
  });

  it.each(["0", "1", "970000", "-15000", "9223372036854775807", "-9223372036854775808"])(
    "accepts the amount %s",
    (minor) => {
      expect(MinorUnitsSchema.safeParse(minor).success).toBe(true);
    },
  );

  it("gives back text that BigInt can read without loss", () => {
    const { minor } = MoneySchema.parse({ minor: "9223372036854775807", currency: "NGN" });

    expect(BigInt(minor)).toBe(9223372036854775807n);
    // The same value through a JSON number (a float) comes back as a different integer:
    expect(BigInt(Number("9223372036854775807"))).not.toBe(9223372036854775807n);
  });

  describe("rejects a float amount, in every form", () => {
    it.each([
      ["a JSON number", 970000],
      ["a JSON float", 9700.5],
      ["a float written in digits", "97.50"],
      ["a trailing .0", "970000.0"],
      ["an exponent", "1e3"],
      ["a capital exponent", "1E3"],
      ["a comma as the decimal mark", "97,50"],
      ["NaN as text", "NaN"],
      ["Infinity as text", "Infinity"],
      ["null", null],
      ["a bigint", 970000n],
    ])("%s", (_label, minor) => {
      expect(MoneySchema.safeParse({ minor, currency: "NGN" }).success).toBe(false);
    });
  });

  describe("rejects text that is not a plain whole number", () => {
    it.each([
      ["empty", ""],
      ["spaces", " 12"],
      ["trailing space", "12 "],
      ["a plus sign", "+5"],
      ["a leading zero", "007"],
      ["negative zero", "-0"],
      ["hex", "0x10"],
      ["a thousands separator", "1,000"],
      ["a lone minus", "-"],
      ["letters", "twelve"],
      ["a newline", "12\n"],
    ])("%s", (_label, minor) => {
      expect(MinorUnitsSchema.safeParse(minor).success).toBe(false);
    });
  });

  it("rejects amounts the database cannot store, instead of passing them on", () => {
    expect(MinorUnitsSchema.safeParse("9223372036854775808").success).toBe(false);
    expect(MinorUnitsSchema.safeParse("-9223372036854775809").success).toBe(false);
    expect(MinorUnitsSchema.safeParse("9".repeat(400)).success).toBe(false);
  });

  it("never throws on hostile input; it answers with a failure", () => {
    for (const hostile of ["1e3", "97.50", "٣", "１２", "\u0000", "9".repeat(10_000)]) {
      expect(() => MinorUnitsSchema.safeParse(hostile)).not.toThrow();
      expect(MinorUnitsSchema.safeParse(hostile).success).toBe(false);
    }
  });

  describe("currency", () => {
    it.each(["ngn", "NG", "NGNN", "N1N", "", " NGN", "₦"])("rejects %j", (currency) => {
      expect(MoneySchema.safeParse({ minor: "1", currency }).success).toBe(false);
    });

    it("must be present", () => {
      expect(MoneySchema.safeParse({ minor: "1" }).success).toBe(false);
      expect(MoneySchema.safeParse({ currency: "NGN" }).success).toBe(false);
    });
  });

  it("strips unknown fields instead of failing, so a newer API does not break an older web build", () => {
    const money = MoneySchema.parse({ minor: "5", currency: "NGN", display: "₦0.05" });

    expect(money).toEqual({ minor: "5", currency: "NGN" });
  });
});
