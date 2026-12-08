import type { Metadata } from "next";
import { Money } from "../../../../components/domain/Money";
import type { MoneyInput, MoneyMode } from "../../../../lib/format/money";

export const metadata: Metadata = { title: "Glyphs" };

// The glyph page (DESIGN.md section 1.3, task T0.10). It answers one question by eye: does the
// naira sign draw in the intended font? Then it shows <Money> in every state it has.

// Font coverage, not Money output. The lone ₦ comes first so DevTools can select it on its own:
// Rendered Fonts then names the font that drew that one character. The last string uses U+2212 (a
// true minus) on purpose, to check the font has that glyph too. Money itself never prints a minus:
// negatives are brackets.
const GLYPH_SAMPLES = ["₦", "₦1,234,567.89", "(₦150.00)", "−₦9,700.00"] as const;

type Family = { label: string; className: string };

const FAMILIES: readonly Family[] = [
  { label: "Fraunces, display", className: "font-display" },
  { label: "Source Sans 3, interface", className: "font-ui" },
  { label: "Source Code Pro, figures", className: "font-mono" },
];

type Sample = { label: string; value: MoneyInput; mode?: MoneyMode };

const SAMPLES: readonly Sample[] = [
  { label: "The acceptance example", value: { minor: "123456789", currency: "NGN" } },
  { label: "Kobo only", value: { minor: "5", currency: "NGN" } },
  { label: "Whole naira", value: { minor: "970000", currency: "NGN" } },
  { label: "Negative amount (stays ink)", value: { minor: "-15000", currency: "NGN" } },
  {
    label: "Negative difference",
    value: { minor: "-15000", currency: "NGN" },
    mode: "difference",
  },
  {
    label: "Positive difference",
    value: { minor: "15000", currency: "NGN" },
    mode: "difference",
  },
  { label: "Zero difference", value: { minor: "0", currency: "NGN" }, mode: "difference" },
  { label: "Another currency", value: { minor: "1200", currency: "USD" } },
  { label: "Invalid: a float", value: { minor: "97.50", currency: "NGN" } },
  { label: "Invalid: too large", value: { minor: "9223372036854775808", currency: "NGN" } },
  { label: "Invalid: currency", value: { minor: "100", currency: "ngn" } },
];

// The widest figure Money can print. It is kept out of the table: one very wide cell makes its
// whole column wide and pushes the short figures off a narrow screen.
const WIDEST: MoneyInput = { minor: "9223372036854775807", currency: "NGN" };

function GlyphRow({ label, className }: { label: string; className: string }) {
  return (
    <div className="border-t border-rule py-3 first:border-t-0">
      <p className="text-caption uppercase text-muted">{label}</p>
      <p className={`mt-1 flex flex-wrap gap-x-6 gap-y-1 text-figure-lg ${className}`}>
        {GLYPH_SAMPLES.map((sample) => (
          <span key={sample}>{sample}</span>
        ))}
      </p>
    </div>
  );
}

export default function GlyphsPage() {
  return (
    <main className="mx-auto max-w-[1240px] p-4 md:p-6">
      <div className="rounded-control border border-rule bg-sheet p-4 md:p-6">
        <p className="font-mono text-small text-muted">Dev › Glyphs</p>
        <h1 className="mt-1 font-display text-h1">Glyph test</h1>
        <p className="mt-2 max-w-[65ch] text-pretty text-lead text-muted">
          Checks that the naira sign is drawn by the intended font, then shows the Money component
          in each of its states. Served by <code className="font-mono">pnpm dev</code> only.
        </p>

        <section aria-labelledby="how-heading" className="mt-6">
          <h2 id="how-heading" className="text-h3">
            How to check
          </h2>
          <ol className="mt-2 max-w-[65ch] list-decimal pl-5 text-body">
            <li>
              In DevTools, select the lone ₦ at the start of a row below in Elements. Open Computed
              and scroll to the bottom, to Rendered Fonts. (The font-family list above it is only
              what was asked for, not what was drawn.)
            </li>
            <li>
              Rendered Fonts must name the family in the row label, and only that family. If a
              second font appears, the ₦ was drawn by a fallback.
            </li>
            <li>Repeat for the ₦ in one row of each family.</li>
          </ol>
        </section>

        <section aria-labelledby="real-heading" className="mt-8">
          <h2 id="real-heading" className="text-h3">
            The fonts as loaded (latin and latin-ext)
          </h2>
          <div className="mt-2">
            {FAMILIES.map((family) => (
              <GlyphRow key={family.label} label={family.label} className={family.className} />
            ))}
          </div>
        </section>

        <section aria-labelledby="subsets-heading" className="mt-8">
          <h2 id="subsets-heading" className="text-h3">
            What latin-ext is for
          </h2>
          <p className="mt-1 max-w-[65ch] text-body text-muted">
            Loading only <code className="font-mono">latin</code> would not remove the ₦: next/font
            keeps every subset&apos;s file and the browser fetches the one it needs. What{" "}
            <code className="font-mono">subsets</code> controls is the preload. Without latin-ext
            preloaded, the ₦ arrives late and can flash in a fallback font.{" "}
            <code className="font-mono">test/fonts.test.ts</code> fails if any font call loses it.
          </p>
        </section>

        <section aria-labelledby="money-heading" className="mt-8">
          <h2 id="money-heading" className="text-h3">
            Money, as drawn
          </h2>
          <p className="mt-1 max-w-[65ch] text-body text-muted">
            The decimal points should line up down each column. The last column copies the displayed
            text when pressed, with a short confirmation beside it.
          </p>
          <p className="mt-1 text-small text-muted sm:hidden">
            On a narrow screen, scroll the table sideways to reach the copyable column.
          </p>
          <div
            role="region"
            aria-label="Money samples"
            tabIndex={0}
            className="mt-2 overflow-x-auto border border-rule"
          >
            <table className="w-full border-separate border-spacing-0 text-table">
              <caption className="sr-only">Money samples, plain and copyable</caption>
              <thead>
                <tr className="text-left text-caption uppercase text-muted">
                  <th
                    scope="col"
                    className="sticky left-0 z-10 min-w-32 border-b border-r border-b-rule-strong border-r-rule bg-sheet px-2 py-2 font-semibold sm:px-3"
                  >
                    Case
                  </th>
                  <th
                    scope="col"
                    className="border-b border-b-rule-strong px-2 py-2 text-right font-semibold sm:px-3"
                  >
                    Plain
                  </th>
                  <th
                    scope="col"
                    className="border-b border-b-rule-strong px-2 py-2 text-right font-semibold sm:px-3"
                  >
                    Copyable
                  </th>
                </tr>
              </thead>
              <tbody className="[&>tr:last-child>*]:border-b-0">
                {SAMPLES.map((sample) => (
                  <tr key={sample.label} className="h-11">
                    {/* The label stays put while the figures scroll, so a row can always be named. */}
                    <th
                      scope="row"
                      className="sticky left-0 z-10 min-w-32 border-b border-r border-b-rule border-r-rule bg-sheet px-2 text-left font-normal sm:px-3"
                    >
                      {sample.label}
                    </th>
                    <td className="border-b border-b-rule px-2 text-right sm:px-3">
                      <Money value={sample.value} mode={sample.mode} />
                    </td>
                    <td className="border-b border-b-rule px-2 text-right sm:px-3">
                      <Money value={sample.value} mode={sample.mode} copyable />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="mt-6 max-w-[65ch] text-body text-muted">
            The widest figure (the largest 64-bit amount). It never wraps; on a narrow screen it
            scrolls.
          </p>
          <div
            role="region"
            aria-label="Widest figure"
            tabIndex={0}
            className="mt-2 overflow-x-auto border border-rule"
          >
            <div className="grid w-max min-w-full grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-1 px-3 py-2 text-table">
              <span className="text-caption uppercase text-muted">Plain</span>
              <span className="justify-self-end">
                <Money value={WIDEST} />
              </span>
              <span className="text-caption uppercase text-muted">Copyable</span>
              <span className="justify-self-end">
                <Money value={WIDEST} copyable />
              </span>
            </div>
          </div>
        </section>

        <section aria-labelledby="size-heading" className="mt-8">
          <h2 id="size-heading" className="text-h3">
            Sizes
          </h2>
          <ul className="mt-2 grid gap-2 text-body">
            <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-rule pb-2">
              <span className="whitespace-nowrap text-muted">inherit (here: table text)</span>
              <span className="ml-auto text-table">
                <Money value={{ minor: "123456789", currency: "NGN" }} />
              </span>
            </li>
            <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-rule pb-2">
              <span className="whitespace-nowrap text-muted">figure</span>
              <span className="ml-auto">
                <Money value={{ minor: "123456789", currency: "NGN" }} size="figure" />
              </span>
            </li>
            <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <span className="whitespace-nowrap text-muted">figure-lg</span>
              <span className="ml-auto">
                <Money value={{ minor: "123456789", currency: "NGN" }} size="figure-lg" />
              </span>
            </li>
          </ul>
        </section>
      </div>
    </main>
  );
}
