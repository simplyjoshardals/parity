import { failureView } from "../../lib/records/failure-copy";
import type { RecordsLoad } from "../../lib/records/load";
import { EmptyState } from "../ui/EmptyState";
import { ErrorState } from "../ui/ErrorState";
import { RecordsTable } from "./RecordsTable";

/** Picks the state for a load: error, empty, or the records (with a note when the list is cut). */
export function RecordsView({ load, retryHref }: { load: RecordsLoad; retryHref: string }) {
  if (load.status === "failed") {
    const view = failureView(load.failure);
    return (
      <ErrorState
        icon={view.icon}
        title={view.title}
        body={view.body}
        reference={load.failure.correlationId}
        {...(view.canRetry && { retryHref })}
      />
    );
  }

  if (load.items.length === 0) {
    return (
      <EmptyState icon="records" title="No records yet.">
        Import a statement or run a scenario to see your first trail.
      </EmptyState>
    );
  }

  const count = load.items.length;
  return (
    <>
      <p className="text-small text-muted">
        {load.hasMore
          ? `Showing the newest ${count} records. Older records are not listed here yet.`
          : `${count} ${count === 1 ? "record" : "records"}`}
      </p>
      <div className="mt-4">
        <RecordsTable items={load.items} />
      </div>
    </>
  );
}
