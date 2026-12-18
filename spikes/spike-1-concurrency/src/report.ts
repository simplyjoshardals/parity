// Turns the run summaries into a table (for the terminal, or in markdown for RESULT.md) and a
// pass/fail verdict. Pure: strings and booleans in, strings and booleans out.
import { ERROR_KINDS, attemptsAccountedFor, type RunSummary } from "./stats.js";
import type { Strategy } from "./strategies/types.js";

export type Verdict = { readonly pass: boolean; readonly problems: readonly string[] };

const totalFailed = (summary: RunSummary): number =>
  ERROR_KINDS.reduce((sum, kind) => sum + summary.failed[kind], 0);

/**
 * A candidate strategy passes only if nothing went wrong at all: no record in two active matches,
 * no half-committed match, every attempt accounted for, the workers' count of matches equal to the
 * database's, and not one attempt ending in an error (a deadlock that was retried and then won is
 * not an error, and is reported separately). The one exception is the error kinds a strategy lists
 * in `expectedFailures` (strategy 4's unique violations): those are its normal way of losing a race.
 * They are counted and printed, never hidden, and every other kind still fails the run. A control
 * is judged only on the harness itself: its failures are the point.
 */
export function judge(
  strategy: Pick<Strategy, "kind" | "expectedFailures">,
  summaries: readonly RunSummary[],
): Verdict {
  const { kind, expectedFailures } = strategy;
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
      const unexpected = ERROR_KINDS.filter(
        (k) => !expectedFailures.includes(k) && s.failed[k] > 0,
      );
      if (unexpected.length > 0) {
        const count = unexpected.reduce((sum, k) => sum + s.failed[k], 0);
        const parts = unexpected.map((k) => `${k} ${s.failed[k]}`);
        problems.push(`${where}: ${count} attempt(s) ended in an error (${parts.join(", ")}).`);
      }
    }
  }
  return { pass: problems.length === 0, problems };
}

/**
 * Retries per attempt that did not end in an error ("per ok attempt"): how many extra transactions
 * the database made the workers run for each answer they got. 0 means no retry at all; 1 means
 * every answer cost one extra try on average. Attempts that failed are left out of the divisor.
 */
export function retriesPerOk(s: RunSummary): number {
  const ok = s.attempts - totalFailed(s);
  return ok > 0 ? (s.retriesDeadlock + s.retriesSerialization) / ok : 0;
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
  { title: "conflict retries", cell: (s) => String(s.retriesSerialization) },
  { title: "retries/ok", cell: (s) => retriesPerOk(s).toFixed(3) },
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

/** The same table as a GitHub-flavoured markdown table, for pasting into RESULT.md. */
export function formatMarkdownTable(summaries: readonly RunSummary[]): string {
  const rows = summaries.map((s) => COLUMNS.map((column) => column.cell(s)));
  const line = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;
  return [
    line(COLUMNS.map((c) => c.title)),
    line(COLUMNS.map(() => "---:")),
    ...rows.map(line),
  ].join("\n");
}
