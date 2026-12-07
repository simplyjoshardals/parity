import { CurrencySchema, MinorUnitsSchema, type Money } from "@parity/contracts";
import { describe, expect, it } from "vitest";
import { formatMoney, parseMinor, type FormattedMoney } from "../lib/format/money";

const INT64_MAX = "9223372036854775807";
const INT64_MIN = "-9223372036854775808";

/** Formats, and fails the test (with a readable message) if the amount was refused. */
function format(minor: string, currency = "NGN", mode: "amount" | "difference" = "amount") {
  const result = formatMoney({ minor, currency }, mode);
  if (!result.ok) throw new Error(`expected ${minor} ${currency} to format, got ${result.reason}`);
  return result;
}

/** A small deterministic generator, so a failure can be reproduced from the same numbers. */
function lcg(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

describe("formatMoney: the acceptance example", () => {
  it("renders 123456789 kobo as ₦1,234,567.89", () => {
    expect(format("123456789").text).toBe("₦1,234,567.89");
  });

  it("accepts a Money exactly as the contract types it", () => {
    const wire: Money = { minor: "970000", currency: "NGN" };
    const result = formatMoney(wire);

    expect(result.ok && result.text).toBe("₦9,700.00");
  });
});

describe("formatMoney: amounts", () => {
  it.each([
    ["0", "₦0.00"],
    ["1", "₦0.01"],
    ["9", "₦0.09"],
    ["99", "₦0.99"],
    ["100", "₦1.00"],
    ["970000", "₦9,700.00"],
    ["99999", "₦999.99"],
    ["100000", "₦1,000.00"],
    ["99999999", "₦999,999.99"],
    ["100000000", "₦1,000,000.00"],
    ["-1", "(₦0.01)"],
    ["-15000", "(₦150.00)"],
    ["-123456789", "(₦1,234,567.89)"],
    [INT64_MAX, "₦92,233,720,368,547,758.07"],
    [INT64_MIN, "(₦92,233,720,368,547,758.08)"],
  ])("%s kobo is %s", (minor, expected) => {
    expect(format(minor).text).toBe(expected);
  });

  it("keeps every digit above 2^53, where a float would round", () => {
    // 9007199254740993 is 2^53 + 1. Number("9007199254740993") is 9007199254740992.
    expect(format("9007199254740993").text).toBe("₦90,071,992,547,409.93");
  });

  it("always shows two decimals", () => {
    for (const minor of ["0", "5", "50", "500", "5000", "-5", "-50"]) {
      expect(format(minor).fraction).toHaveLength(2);
    }
  });

  it("keeps a negative amount in ink: danger is for differences only", () => {
    expect(format("-15000").tone).toBe("ink");
    expect(format("0").tone).toBe("ink");
    expect(format("15000").tone).toBe("ink");
  });
});

describe("formatMoney: differences", () => {
  it("shows a negative difference in parentheses, in danger", () => {
    const result = format("-15000", "NGN", "difference");

    expect(result.text).toBe("(₦150.00)");
    expect(result.tone).toBe("danger");
    expect(result.negative).toBe(true);
  });

  it("shows a positive difference with a plus, in danger", () => {
    const result = format("15000", "NGN", "difference");

    expect(result.text).toBe("+₦150.00");
    expect(result.tone).toBe("danger");
    expect(result.lead).toBe("+");
  });

  it("shows a zero difference as ₦0.00 with no sign, muted and never danger", () => {
    const result = format("0", "NGN", "difference");

    expect(result.text).toBe("₦0.00");
    expect(result.tone).toBe("muted");
    expect(result.lead).toBe("");
    expect(result.negative).toBe(false);
  });

  it("does not add a plus to a plain amount", () => {
    expect(format("15000").text).toBe("₦150.00");
  });
});

describe("formatMoney: other currencies", () => {
  it("puts the ISO code and a space before the number", () => {
    expect(format("1200", "USD").text).toBe("USD 12.00");
    expect(format("-1200", "USD").text).toBe("(USD 12.00)");
    expect(format("1200", "USD", "difference").text).toBe("+USD 12.00");
  });

  it("does not use the naira sign for another currency", () => {
    expect(format("1200", "USD").symbol).toBe("USD");
    expect(format("1200", "NGN").symbol).toBe("₦");
  });
});

describe("formatMoney: the pieces <Money> draws", () => {
  it("joins back into the displayed text, which is what is copied", () => {
    const samples: [string, string, "amount" | "difference"][] = [
      ["123456789", "NGN", "amount"],
      ["-15000", "NGN", "amount"],
      ["-15000", "NGN", "difference"],
      ["15000", "NGN", "difference"],
      ["0", "NGN", "difference"],
      ["-1200", "USD", "amount"],
      ["1200", "USD", "difference"],
    ];
    for (const [minor, currency, mode] of samples) {
      const r: FormattedMoney = format(minor, currency, mode);
      expect(r.text).toBe(`${r.lead}${r.symbol}${r.separator}${r.integer}.${r.fraction}${r.close}`);
    }
  });

  it("opens and closes a parenthesis together, and only for a negative figure", () => {
    for (const minor of ["-1", "-15000", INT64_MIN]) {
      const r = format(minor);
      expect([r.lead, r.close]).toEqual(["(", ")"]);
    }
    for (const minor of ["0", "1", "15000", INT64_MAX]) {
      const r = format(minor);
      expect(r.close).toBe("");
      expect(r.lead).toBe("");
    }
  });

  it("never puts a minus sign in the displayed text (the sign is the parentheses)", () => {
    for (const minor of ["-1", "-15000", INT64_MIN]) {
      expect(format(minor).text).not.toMatch(/[-\u2212]/);
    }
  });

  it("gives the integer kobo for the title", () => {
    expect(format("970000").title).toBe("970000 kobo");
    expect(format("-15000").title).toBe("-15000 kobo");
    expect(format("0").title).toBe("0 kobo");
    expect(format("1200", "USD").title).toBe("1200 minor units");
  });

  it("gives screen readers a spoken sign and no parentheses", () => {
    expect(format("-15000").spoken).toBe("minus ₦150.00");
    expect(format("-15000", "NGN", "difference").spoken).toBe("minus ₦150.00");
    expect(format("15000", "NGN", "difference").spoken).toBe("plus ₦150.00");
    expect(format("15000").spoken).toBe("₦150.00");
    expect(format("0", "NGN", "difference").spoken).toBe("₦0.00");
    expect(format("-1200", "USD").spoken).toBe("minus USD 12.00");
  });
});

describe("formatMoney: grouping, checked against Intl as an independent oracle", () => {
  // Intl is used here only, in the test, to check our hand-written grouping. Production code
  // never uses it. Intl formats a BigInt exactly, so there is no float in the comparison.
  const oracle = new Intl.NumberFormat("en-US", { useGrouping: true });

  it("agrees on 600 amounts of every length up to the 64-bit limit", () => {
    const next = lcg(20261207);
    for (let i = 0; i < 600; i += 1) {
      const length = 1 + Math.floor(next() * 19);
      let digits = "";
      for (let d = 0; d < length; d += 1) digits += Math.floor(next() * 10);
      const magnitude = BigInt(digits);
      if (magnitude > BigInt(INT64_MAX)) continue;
      const minor = next() < 0.5 ? magnitude : -magnitude;
      if (minor === 0n) continue;

      const result = format(minor.toString());
      const abs = minor < 0n ? -minor : minor;

      expect(result.integer).toBe(oracle.format(abs / 100n));
      expect(result.fraction).toBe((abs % 100n).toString().padStart(2, "0"));
      expect(result.negative).toBe(minor < 0n);
    }
  });
});

describe("parseMinor", () => {
  it.each([
    ["0", 0n],
    ["1", 1n],
    ["970000", 970000n],
    ["-15000", -15000n],
    [INT64_MAX, 9223372036854775807n],
    [INT64_MIN, -9223372036854775808n],
  ])("reads %s", (text, value) => {
    expect(parseMinor(text)).toEqual({ ok: true, value });
  });

  it.each([
    ["a JSON number", 970000],
    ["a float", 9700.5],
    ["a bigint", 970000n],
    ["null", null],
    ["undefined", undefined],
    ["an object", { minor: "1" }],
  ])("says not-text for %s", (_label, input) => {
    expect(parseMinor(input)).toEqual({ ok: false, reason: "not-text" });
  });

  it.each([
    ["a float written in digits", "97.50"],
    ["a trailing .0", "970000.0"],
    ["an exponent", "1e3"],
    ["a capital exponent", "1E3"],
    ["a comma as the decimal mark", "97,50"],
    ["a thousands separator", "1,000"],
    ["empty", ""],
    ["a leading space", " 12"],
    ["a trailing space", "12 "],
    ["a plus sign", "+5"],
    ["a leading zero", "007"],
    ["negative zero", "-0"],
    ["hex", "0x10"],
    ["a lone minus", "-"],
    ["letters", "twelve"],
    ["a newline", "12\n"],
    ["Arabic-Indic digits", "٣"],
    ["full-width digits", "１２"],
    ["a null character", "\u0000"],
    ["NaN as text", "NaN"],
    ["Infinity as text", "Infinity"],
  ])("says malformed for %s", (_label, input) => {
    expect(parseMinor(input)).toEqual({ ok: false, reason: "malformed" });
  });

  it("says out-of-range for digits that do not fit in signed 64-bit, without throwing", () => {
    for (const input of [
      "9223372036854775808",
      "-9223372036854775809",
      "99999999999999999999",
      "9".repeat(400),
      "-" + "9".repeat(400),
      "9".repeat(10_000),
    ]) {
      expect(parseMinor(input)).toEqual({ ok: false, reason: "out-of-range" });
    }
  });

  it("never throws, whatever it is given", () => {
    const hostile: unknown[] = [
      Symbol("x"),
      () => 1,
      [],
      ["1"],
      new String("12"),
      { toString: () => "12" },
      Number.NaN,
      "\ud800",
    ];
    for (const input of hostile) {
      expect(() => parseMinor(input)).not.toThrow();
      expect(parseMinor(input).ok).toBe(false);
    }
  });
});

describe("formatMoney: refusing input it cannot show", () => {
  it.each([
    ["a JSON number", 970000, "minor-not-text"],
    ["missing", undefined, "minor-not-text"],
    ["a float written in digits", "97.50", "minor-malformed"],
    ["an exponent", "1e3", "minor-malformed"],
    ["negative zero", "-0", "minor-malformed"],
    ["too large", "9223372036854775808", "minor-out-of-range"],
  ])("says why when minor is %s", (_label, minor, reason) => {
    expect(formatMoney({ minor, currency: "NGN" })).toEqual({ ok: false, reason });
  });

  it.each([
    ["lower case", "ngn"],
    ["too short", "NG"],
    ["too long", "NGNN"],
    ["a digit in it", "N1N"],
    ["empty", ""],
    ["a leading space", " NGN"],
    ["the naira sign itself", "₦"],
    ["missing", undefined],
    ["a number", 566],
  ])("says currency-malformed when currency is %s", (_label, currency) => {
    expect(formatMoney({ minor: "1", currency })).toEqual({
      ok: false,
      reason: "currency-malformed",
    });
  });

  it("reports the amount first when both parts are wrong", () => {
    expect(formatMoney({ minor: "1e3", currency: "ngn" })).toEqual({
      ok: false,
      reason: "minor-malformed",
    });
  });

  it("never returns a figure for a refused amount", () => {
    const result = formatMoney({ minor: "97.50", currency: "NGN" });

    expect(result).not.toHaveProperty("text");
    expect(result).not.toHaveProperty("integer");
  });
});

describe("agreement with the contract schemas", () => {
  // The formatter keeps its own copy of the contract's rules (see money.ts). These samples are
  // run through both, so a change to MinorUnitsSchema or CurrencySchema that the formatter does
  // not follow fails here instead of showing a figure the API would have refused.
  const fixedMinor = [
    "0",
    "1",
    "970000",
    "-15000",
    INT64_MAX,
    INT64_MIN,
    "9223372036854775808",
    "-9223372036854775809",
    "9".repeat(400),
    "97.50",
    "970000.0",
    "1e3",
    "1E3",
    "97,50",
    "1,000",
    "",
    " 12",
    "12 ",
    "+5",
    "007",
    "-0",
    "0x10",
    "-",
    "twelve",
    "12\n",
    "٣",
    "１２",
    "\u0000",
    "NaN",
    "Infinity",
  ];

  it("accepts and refuses the same minor text, on fixed samples", () => {
    for (const text of fixedMinor) {
      expect(parseMinor(text).ok, JSON.stringify(text)).toBe(
        MinorUnitsSchema.safeParse(text).success,
      );
    }
  });

  it("accepts and refuses the same minor text, on 3000 generated strings", () => {
    const alphabet = "0123456789-+.,e \n";
    const next = lcg(7);
    for (let i = 0; i < 3000; i += 1) {
      const length = Math.floor(next() * 9);
      let text = "";
      for (let c = 0; c < length; c += 1) text += alphabet[Math.floor(next() * alphabet.length)];
      expect(parseMinor(text).ok, JSON.stringify(text)).toBe(
        MinorUnitsSchema.safeParse(text).success,
      );
    }
  });

  it("agrees on the 64-bit edges, one either side", () => {
    const max = BigInt(INT64_MAX);
    const min = BigInt(INT64_MIN);
    for (const value of [max - 1n, max, max + 1n, min - 1n, min, min + 1n, 0n, 1n, -1n]) {
      const text = value.toString();
      expect(parseMinor(text).ok, text).toBe(MinorUnitsSchema.safeParse(text).success);
    }
  });

  it("accepts and refuses the same currency", () => {
    for (const currency of ["NGN", "USD", "ngn", "NG", "NGNN", "N1N", "", " NGN", "₦", "NGN\n"]) {
      const formatted = formatMoney({ minor: "1", currency }).ok;
      expect(formatted, JSON.stringify(currency)).toBe(CurrencySchema.safeParse(currency).success);
    }
  });
});
