import { z } from "zod";

// Money on the wire is `{ "minor": "970000", "currency": "NGN" }` (BACKEND_CONTRACT.md section 1).
// `minor` is a decimal STRING of whole kobo, never a JSON number: a number is a float, which can
// lose precision and cannot hold a bigint. A client turns it into a bigint with `BigInt(minor)`.

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

/**
 * Digits only, optional minus, no leading zeros, no "-0", no plus, no spaces, no exponent, no
 * decimal point. The range check is a second step (`pipe`) on purpose: a refinement written after
 * the pattern still runs when the pattern fails, and BigInt("1e3") throws instead of rejecting.
 */
export const MinorUnitsSchema = z
  .string()
  .regex(/^(0|-?[1-9]\d*)$/, "must be a whole number written as digits, such as 970000 or -15000")
  .pipe(
    z.string().refine((digits) => {
      const value = BigInt(digits);
      return value >= INT64_MIN && value <= INT64_MAX;
    }, "is outside the range the database can store (signed 64-bit)"),
  );

export const CurrencySchema = z.string().regex(/^[A-Z]{3}$/, "must be three capital letters");

/** Signed, because a difference can be negative. Whether an amount must be positive is a rule of the field that uses it. */
export const MoneySchema = z.object({
  minor: MinorUnitsSchema,
  currency: CurrencySchema,
});

export type Money = z.infer<typeof MoneySchema>;
