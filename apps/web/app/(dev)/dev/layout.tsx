import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { devRoutesEnabled } from "../../../lib/dev";

// Everything under /dev is for the developer: the glyph page here, the state and component
// galleries later. A production build answers 404 for all of it. Under `pnpm dev` it is served;
// under `pnpm start` it is not, because that runs a production build.
export default function DevLayout({ children }: { children: ReactNode }) {
  if (!devRoutesEnabled(process.env.NODE_ENV)) notFound();
  return children;
}
