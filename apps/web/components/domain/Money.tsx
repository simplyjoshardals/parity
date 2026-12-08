import {
  formatMoney,
  type MoneyFormatErrorReason,
  type MoneyInput,
  type MoneyMode,
  type MoneyTone,
} from "../../lib/format/money";
import { MoneyCopy } from "../islands/MoneyCopy";

// Money is drawn here and nowhere else (DESIGN.md section 4.1). It is a Server Component: a plain
// span with no JavaScript. Only `copyable` pulls in the small MoneyCopy island, so a table of a
// hundred figures does not become a hundred tab stops.

// Strong is the integer and the brackets; soft is the symbol, the point and the kobo digits. A
// difference that disagrees is danger all the way through, so the whole figure reads as one thing.
const TONE_CLASS: Record<MoneyTone, { strong: string; soft: string }> = {
  ink: { strong: "text-ink", soft: "text-muted" },
  muted: { strong: "text-muted", soft: "text-muted" },
  danger: { strong: "text-danger", soft: "text-danger" },
};

// `inherit` follows the surrounding text (a table cell). The other two are the figure sizes in
// DESIGN.md section 1.3.
const SIZE_CLASS = {
  inherit: "",
  figure: "text-figure",
  "figure-lg": "text-figure-lg",
} as const;

const INVALID_TITLE: Record<MoneyFormatErrorReason, string> = {
  "minor-not-text": "The amount is not text, so it cannot be a whole number of kobo.",
  "minor-malformed": "The amount is not a whole number of kobo written in digits.",
  "minor-out-of-range": "The amount is outside the signed 64-bit range.",
  "currency-malformed": "The currency is not a three-letter upper-case code.",
};

type MoneyProps = {
  /** A contracts `Money`. Typed wider on purpose: the data may be a mock or unvalidated. */
  value: MoneyInput;
  /** `difference` is signed and coloured by what it says (DESIGN.md 4.1). Default `amount`. */
  mode?: MoneyMode;
  size?: keyof typeof SIZE_CLASS;
  /** Click or Enter copies the displayed text. Only for figures worth copying. */
  copyable?: boolean;
};

export function Money({ value, mode = "amount", size = "inherit", copyable = false }: MoneyProps) {
  const result = formatMoney(value, mode);

  if (!result.ok) {
    // Never a guessed figure. The words carry the meaning, so colour is not the only signal.
    return (
      <span
        title={INVALID_TITLE[result.reason]}
        className="inline-block whitespace-nowrap rounded-control border border-danger px-1 text-small text-danger"
      >
        Invalid amount
      </span>
    );
  }

  const tone = TONE_CLASS[result.tone];

  const figure = (
    <>
      {/* The pieces are for the eye. Screen readers get the sentence below instead of "(", "₦",
          "150" and ".00" read one by one. */}
      <span aria-hidden="true" className={`select-none ${tone.strong}`}>
        {result.lead}
        <span className={`text-[0.85em] ${tone.soft}`}>
          {result.symbol}
          {result.separator}
        </span>
        {result.integer}
        <span className={tone.soft}>.{result.fraction}</span>
        {/* The closing bracket hangs. Figures without one reserve its width, invisibly, so the
            decimal points line up down a column. */}
        <span className={result.close ? undefined : "invisible"}>{")"}</span>
      </span>
      <span className="sr-only">{result.spoken}</span>
    </>
  );

  const classes = ["font-mono whitespace-nowrap", SIZE_CLASS[size]].filter(Boolean).join(" ");

  if (copyable) {
    return (
      <span className={classes}>
        <MoneyCopy text={result.text} spoken={result.spoken} title={result.title}>
          {figure}
        </MoneyCopy>
      </span>
    );
  }

  return (
    <span title={result.title} className={classes}>
      {figure}
    </span>
  );
}
