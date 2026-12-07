import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getThemePreference } from "../lib/theme/server";
import { serverDataTheme } from "../lib/theme/theme";
import { fontVariables } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Parity", template: "%s · Parity" },
  description: "Three sources that agree are in parity. Parity shows where they do not.",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const preference = await getThemePreference();

  return (
    // suppressHydrationWarning is on <html> only: theme-init.js sets data-theme before React
    // hydrates when the preference is "system", so the attribute may differ from the server's.
    <html
      lang="en-NG"
      data-theme={serverDataTheme(preference)}
      className={fontVariables}
      suppressHydrationWarning
    >
      <head>
        {/* Blocking on purpose: no async or defer. It must run before first paint. */}
        <script src="/theme-init.js" />
      </head>
      <body>{children}</body>
    </html>
  );
}
