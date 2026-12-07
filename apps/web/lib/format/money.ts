// Money formatting: the pure rules behind <Money>. DESIGN.md section 4.1.
//
// No Intl and no floating point, on purpose. Intl output depends on the visitor's locale, and a
// kobo amount above 2^53 loses digits as a float. Everything here is BigInt and string work, so
// the same amount renders the same characters on every machine, and what is copied is what is shown.

// The same rules as `MinorUnitsSchema` and `CurrencySchema` in @parity/contracts. They are written
// out here instead of imported so this file stays a plain module with no runtime import of the
// package (T0.11 is the first web code to do that). test/money-format.test.ts runs both against
// the same samples and fails if they ever disagree.
const MINOR_PATTERN = /^(0|-?[1-9]\d*)$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
// Longest text that can be in range: a minus sign and the 19 digits of 9223372036854775807.
// Anything longer that passed MINOR_PATTERN has no leading zeros, so it is out of range, and we
// can say so without turning a hostile ten-thousand-digit string into a BigInt.
const MAX_MINOR_LENGTH = 20;

export type MinorError = "not-text" | "malformed" | "out-of-range";

export type ParseMinorResult =
  | { readonly ok: true; readonly value: bigint }
  | { readonly ok: false; readonly reason: MinorError };

/**
 * Reads the `minor` text of a Money (whole kobo) into a bigint. Never throws and never guesses:
 * anything but digits with an optional minus, or a value outside signed 64-bit, is an error the
 * caller can tell apart. `input` is `unknown` because the data may come from a mock or from a
 * response nobody validated yet (T0.11 validates in development only).
 */
export function parseMinor(input: unknown): ParseMinorResult {
  if (typeof input !== "string") return { ok: false, reason: "not-text" };
  if (!MINOR_PATTERN.test(input)) return { ok: false, reason: "malformed" };
  if (input.length > MAX_MINOR_LENGTH) return { ok: false, reason: "out-of-range" };
  const value = BigInt(input); // safe: the pattern allowed digits only
  if (value < INT64_MIN || value > INT64_MAX) return { ok: false, reason: "out-of-range" };
  return { ok: true, value };
}

/** What `formatMoney` needs. A contracts `Money` is assignable to it; see the note on `parseMinor`. */
export type MoneyInput = { readonly minor: unknown; readonly currency: unknown };

/**
 * `amount`: a plain figure. A negative one is shown in parentheses but stays in ink, because
 * danger is reserved for money that disagrees (DESIGN.md section 1.2).
 * `difference`: signed. Non-zero is danger (negative in parentheses, positive with a plus); zero is muted.
 */
export type MoneyMode = "amount" | "difference";

export type MoneyTone = "ink" | "muted" | "danger";

export type MoneyFormatErrorReason =
  "minor-not-text" | "minor-malformed" | "minor-out-of-range" | "currency-malformed";

export type MoneyFormatError = { readonly ok: false; readonly reason: MoneyFormatErrorReason };

/**
 * The text split the way <Money> draws it: `lead`, `symbol`, `separator`, `integer`, a point,
 * `fraction`, `close`. Joined in that order they are `text`, which is also what gets copied.
 */
export type FormattedMoney = {
  readonly ok: true;
  readonly minor: bigint;
  readonly negative: boolean;
  readonly tone: MoneyTone;
  /** `(` for a negative figure, `+` for a positive difference, otherwise empty. */
  readonly lead: "" | "(" | "+";
  /** `₦` for NGN, otherwise the ISO code. */
  readonly symbol: string;
  /** A space after an ISO code (`USD 12.00`), none after `₦`. */
  readonly separator: "" | " ";
  /** Whole currency units with commas, such as `1,234,567`. */
  readonly integer: string;
  /** Always two digits. */
  readonly fraction: string;
  /** `)` for a negative figure, otherwise empty. */
  readonly close: "" | ")";
  /** The displayed figure as one string. Never contains a minus sign. */
  readonly text: string;
  /** What a screen reader says: the figure with `minus` or `plus` spelled out and no parentheses. */
  readonly spoken: string;
  /** The integer minor units, for the element's `title`: `970000 kobo`. */
  readonly title: string;
};

export type FormatMoneyResult = FormattedMoney | MoneyFormatError;

const MINOR_REASON: Record<MinorError, MoneyFormatErrorReason> = {
  "not-text": "minor-not-text",
  malformed: "minor-malformed",
  "out-of-range": "minor-out-of-range",
};

/**
 * Two decimals for every currency. The contract carries no currency exponent, and REQUIREMENTS
 * says NGN only for the MVP. A currency with another exponent (JPY has none, KWD has three) needs
 * the contract to say so first, then this function.
 */
export function formatMoney(money: MoneyInput, mode: MoneyMode = "amount"): FormatMoneyResult {
  const parsed = parseMinor(money.minor);
  if (!parsed.ok) return { ok: false, reason: MINOR_REASON[parsed.reason] };
  const { currency } = money;
  if (typeof currency !== "string" || !CURRENCY_PATTERN.test(currency)) {
    return { ok: false, reason: "currency-malformed" };
  }

  const minor = parsed.value;
  const negative = minor < 0n;
  const isNaira = currency === "NGN";

  const digits = (negative ? -minor : minor).toString().padStart(3, "0");
  const integer = digits.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, ",");
  const fraction = digits.slice(-2);

  const lead = negative ? "(" : mode === "difference" && minor > 0n ? "+" : "";
  const close = negative ? ")" : "";
  const symbol = isNaira ? "₦" : currency;
  const separator = isNaira ? "" : " ";
  const tone: MoneyTone = mode === "amount" ? "ink" : minor === 0n ? "muted" : "danger";

  const figure = `${symbol}${separator}${integer}.${fraction}`;
  const spokenSign = negative ? "minus " : lead === "+" ? "plus " : "";

  return {
    ok: true,
    minor,
    negative,
    tone,
    lead,
    symbol,
    separator,
    integer,
    fraction,
    close,
    text: `${lead}${figure}${close}`,
    spoken: `${spokenSign}${figure}`,
    title: `${minor.toString()} ${isNaira ? "kobo" : "minor units"}`,
  };
}
