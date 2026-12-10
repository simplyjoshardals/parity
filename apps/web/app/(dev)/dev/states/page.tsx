import type { Metadata } from "next";
import { RecordsSkeleton } from "../../../../components/domain/RecordsSkeleton";
import { RecordsView } from "../../../../components/domain/RecordsView";
import {
  EMPTY_LOAD,
  OK_LOAD,
  PARTIAL_LOAD,
  SAMPLE_ROWS,
  failedLoad,
} from "../../../../lib/records/fixtures";
import type { RecordsLoad } from "../../../../lib/records/load";

export const metadata: Metadata = { title: "States" };

// Every state of the records screen, drawn from fixtures, so the hard ones (an error, a slow load,
// an auth failure) can be looked at without staging them. DESIGN.md 6.1, FRONTEND_ARCHITECTURE.md
// 11.1. Mock mode (T0.14, ADR 0014) serves whole screens through ?scenario=, from its own fixture.

type Variant = { id: string; title: string; load: RecordsLoad | "loading" };

const VARIANTS: readonly Variant[] = [
  { id: "loading", title: "Loading", load: "loading" },
  {
    id: "success",
    title: "Success: one row of every kind, a voided one, an invalid amount",
    load: OK_LOAD,
  },
  {
    id: "one",
    title: "Success: a single record",
    load: { ...OK_LOAD, items: SAMPLE_ROWS.slice(0, 1) },
  },
  { id: "partial", title: "Partial: the list is cut at the API's page size", load: PARTIAL_LOAD },
  { id: "empty", title: "Empty: first use", load: EMPTY_LOAD },
  {
    id: "error",
    title: "Error: something went wrong",
    load: failedLoad({ kind: "problem", code: "INTERNAL_ERROR" }),
  },
  {
    id: "unreachable",
    title: "Error: the API did not answer",
    load: failedLoad({ kind: "network" }),
  },
  {
    id: "timeout",
    title: "Error: the API took too long",
    load: failedLoad({ kind: "timeout", correlationId: null }),
  },
  {
    id: "unauthenticated",
    title: "Permission: not signed in",
    load: failedLoad({ kind: "problem", code: "UNAUTHENTICATED" }),
  },
  {
    id: "forbidden",
    title: "Permission: role not allowed",
    load: failedLoad({ kind: "problem", code: "FORBIDDEN" }),
  },
  {
    id: "deactivated",
    title: "Permission: account turned off",
    load: failedLoad({ kind: "problem", code: "ACCOUNT_DEACTIVATED" }),
  },
];

export default function StatesPage() {
  return (
    <main className="mx-auto max-w-[1240px] p-4 md:p-6">
      <h1 className="font-display text-h2">States</h1>
      <p className="mt-1 text-lead text-muted">The records screen in each state.</p>
      <nav aria-label="States" className="mt-4">
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-small">
          {VARIANTS.map((variant) => (
            <li key={variant.id}>
              <a href={`#${variant.id}`} className="underline">
                {variant.id}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      {VARIANTS.map((variant) => (
        <section key={variant.id} id={variant.id} aria-label={variant.title} className="mt-8">
          <p className="mb-2 font-mono text-small text-muted">{variant.title}</p>
          <div className="rounded-control border border-rule bg-sheet p-4 md:p-6">
            {variant.load === "loading" ? (
              <RecordsSkeleton />
            ) : (
              <RecordsView load={variant.load} retryHref="/dev/states" />
            )}
          </div>
        </section>
      ))}
    </main>
  );
}
