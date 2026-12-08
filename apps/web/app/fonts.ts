import { Fraunces, Source_Code_Pro, Source_Sans_3 } from "next/font/google";

// Each call repeats subsets: ["latin", "latin-ext"] as a literal on purpose. next/font reads its
// options at build time and rejects a shared constant or a shorthand key ("Unexpected key").
// latin-ext is required for the preload: the naira sign (U+20A6) lives there. next/font keeps every
// subset's file whatever `subsets` says, so "latin" alone would still draw the sign, but late, and
// it can flash in a fallback font (DESIGN.md section 1.3). test/fonts.test.ts guards it.

// Fraunces is a variable font; the opsz axis lets headings use the optical size that suits them.
export const fraunces = Fraunces({
  subsets: ["latin", "latin-ext"],
  axes: ["opsz"],
  variable: "--font-fraunces",
  display: "swap",
});

export const sourceSans = Source_Sans_3({
  subsets: ["latin", "latin-ext"],
  variable: "--font-source-sans",
  display: "swap",
});

export const sourceCode = Source_Code_Pro({
  subsets: ["latin", "latin-ext"],
  variable: "--font-source-code",
  display: "swap",
});

export const fontVariables = [fraunces, sourceSans, sourceCode]
  .map((font) => font.variable)
  .join(" ");
