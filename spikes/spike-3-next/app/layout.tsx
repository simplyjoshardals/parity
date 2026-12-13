import type { Metadata } from "next";
import type { ReactNode } from "react";

// Spike 3D (T0b.4): a diagnostic page, not a product screen. No tokens, no fonts, no styling on purpose.
export const metadata: Metadata = { title: "Spike 3D: single origin and Next forwarding" };

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
