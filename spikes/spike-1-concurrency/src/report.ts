// Turns the run summaries into a table for the terminal and a pass/fail verdict. Pure: strings and
// booleans in, strings and booleans out.
import { ERROR_KINDS, attemptsAccountedFor, type RunSummary } from "./stats.js";

export type Verdict = { readonly pass: boolean; readonly problems: readonly string[] };

const totalFailed = (summary: RunSummary): number =>
  ERROR_KINDS.reduce((sum, kind) => sum + summary.failed[kind], 0);

/**
 * A candidate strategy passes only if nothing went wrong at all: no record in two active matches,
 * no half-committed match, every attempt accounted for, the workers' count of matches equal to the
 * database's, and not one attempt ending in an error (a deadlock that was retried and then won is
 * not an error, and is reported separately). A control is judged only on the harness itself: its
 * failures are the point.
 */
export function judge(kind: "candidate" | "control", summaries: readonly RunSummary[]): Verdict {
  const problems: string[] = [];
  for (const s of summaries) {
    const where = `${s.workers} workers`;
    if (!attemptsAccountedFor(s)) problems.push(`${where}: some attempts ended as nothing (lost).`);
    if (s.accountingGap !== 0) {
      problems.push(
        `${where}: workers counted ${s.accountingGap > 0 ? "more" : "fewer"} matches than the database holds (gap ${s.accountingGap}).`,
      );
    }
    if (s.emptyMatches > 0) problems.push(`${where}: ${s.emptyMatches} match(es) with no items.`);
    if (s.failed.unknown > 0) {
      problems.push(
        `${where}: ${s.failed.unknown} unclassified error(s): ${s.unknownErrorSample ?? "no message"}`,
      );
    }
    if (kind === "candidate") {
      if (s.doubleMatched > 0)
        problems.push(`${where}: ${s.doubleMatched} record(s) in two active matches.`);
      const failed = totalFailed(s);
      if (failed > 0) {
        const parts = ERROR_KINDS.filter((k) => s.failed[k] > 0).map((k) => `${k} ${s.failed[k]}`);
        problems.push(`${where}: ${failed} attempt(s) ended in an error (${parts.join(", ")}).`);
      }
    }
  }
  return { pass: problems.length === 0, problems };
}

const COLUMNS: readonly {
  readonly title: string;
  readonly cell: (s: RunSummary) => string;
}[] = [
  { title: "workers", cell: (s) => String(s.workers) },
  { title: "attempts", cell: (s) => String(s.attempts) },
  { title: "matched", cell: (s) => String(s.matched) },
  { title: "rejected", cell: (s) => String(s.alreadyMatched + s.recordNotFound) },
  { title: "double", cell: (s) => String(s.doubleMatched) },
  { title: "deadlock retries", cell: (s) => String(s.retriesDeadlock) },
  { title: "failed", cell: (s) => String(totalFailed(s)) },
  { title: "unique viol.", cell: (s) => String(s.failed.unique_violation) },
  { title: "attempts/s", cell: (s) => s.attemptsPerSecond.toFixed(0) },
  { title: "p50 ms", cell: (s) => s.p50Ms.toFixed(1) },
  { title: "p95 ms", cell: (s) => s.p95Ms.toFixed(1) },
  { title: "p99 ms", cell: (s) => s.p99Ms.toFixed(1) },
];

export function formatTable(summaries: readonly RunSummary[]): string {
  const rows = summaries.map((s) => COLUMNS.map((column) => column.cell(s)));
  const widths = COLUMNS.map((column, index) =>
    Math.max(column.title.length, ...rows.map((row) => row[index]?.length ?? 0)),
  );
  const line = (cells: readonly string[]): string =>
    cells.map((cell, index) => cell.padStart(widths[index] ?? 0)).join("  ");
  return [line(COLUMNS.map((c) => c.title)), ...rows.map(line)].join("\n");
}
