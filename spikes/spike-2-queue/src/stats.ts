// Spike 2D (T0b.12): the numbers for the comparison. Pure, so the arithmetic is unit-tested and the
// report cannot be wrong because of a typo in a test.
export interface TimingSummary {
  readonly count: number;
  readonly minMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly meanMs: number;
}

export type TimingResult =
  | { readonly ok: true; readonly summary: TimingSummary }
  | { readonly ok: false; readonly error: { readonly kind: "no_samples" | "invalid_sample" } };

/** Nearest-rank percentile of an ascending list. `fraction` is in (0, 1]. */
export function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

export function summariseTimings(samplesMs: readonly number[]): TimingResult {
  if (samplesMs.length === 0) return { ok: false, error: { kind: "no_samples" } };
  if (samplesMs.some((sample) => !Number.isFinite(sample) || sample < 0)) {
    return { ok: false, error: { kind: "invalid_sample" } };
  }
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const total = sorted.reduce((sum, sample) => sum + sample, 0);
  return {
    ok: true,
    summary: {
      count: sorted.length,
      minMs: sorted[0] ?? 0,
      p50Ms: percentile(sorted, 0.5),
      p95Ms: percentile(sorted, 0.95),
      maxMs: sorted[sorted.length - 1] ?? 0,
      meanMs: total / sorted.length,
    },
  };
}

/** One line for the test log, rounded to a tenth of a millisecond. */
export function formatTimings(label: string, summary: TimingSummary): string {
  const ms = (value: number): string => value.toFixed(1);
  return (
    `${label}: n=${String(summary.count)} p50=${ms(summary.p50Ms)}ms p95=${ms(summary.p95Ms)}ms ` +
    `mean=${ms(summary.meanMs)}ms min=${ms(summary.minMs)}ms max=${ms(summary.maxMs)}ms`
  );
}

/** Jobs per second for `count` jobs that took `elapsedMs`. */
export function throughputPerSecond(count: number, elapsedMs: number): number {
  return elapsedMs <= 0 ? 0 : (count * 1000) / elapsedMs;
}
