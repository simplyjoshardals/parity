import type { ReactNode } from "react";

/** The page header and sheet of /records, shared by the page and its loading state. */
export function RecordsFrame({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto max-w-[1240px] p-4 md:p-6">
      <div className="rounded-control border border-rule bg-sheet p-4 md:p-6">
        {/* An h1 in the h2 style: every page needs one, and the shell (S1) has none of its own. */}
        <h1 className="font-display text-h2">Records</h1>
        <p className="mt-1 text-pretty text-lead text-muted">
          What each source has reported, newest first.
        </p>
        <hr className="my-4 border-rule" />
        {children}
      </div>
    </main>
  );
}
