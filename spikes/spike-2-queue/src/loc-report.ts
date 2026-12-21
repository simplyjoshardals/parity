// Spike 2D (T0b.12): prints the owned-code comparison. Run it with `pnpm --filter @parity/spike-2 loc`.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { countDeclarations } from "./loc.js";
import {
  BOSS_RELAY_PATH,
  ESTIMATED_MISSING_CAPABILITY_LINES,
  MAX_OWNED_CODE_RATIO,
  OUTBOX_PATH,
  PGBOSS_PATH,
  compareOwnedCode,
  type CountSpec,
} from "./loc-manifest.js";

const spikeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function countPath(specs: readonly CountSpec[]): { total: number; lines: string[] } | null {
  let total = 0;
  const lines: string[] = [];
  for (const spec of specs) {
    const result = countDeclarations(
      readFileSync(path.join(spikeRoot, spec.file), "utf8"),
      spec.names,
    );
    if (!result.ok) {
      console.error(`${spec.file}: not found: ${result.error.names.join(", ")}`);
      return null;
    }
    total += result.total;
    lines.push(`  ${spec.file}: ${String(result.total)}`);
  }
  return { total, lines };
}

const pgBoss = countPath(PGBOSS_PATH);
const outbox = countPath(OUTBOX_PATH);
const relay = countPath(BOSS_RELAY_PATH);
if (pgBoss === null || outbox === null || relay === null) process.exit(1);

const comparison = compareOwnedCode(pgBoss.total, outbox.total);
console.info(`pg-boss path (code we own around the library): ${String(pgBoss.total)} lines`);
console.info(pgBoss.lines.join("\n"));
console.info(`outbox path (runs the work itself): ${String(outbox.total)} lines`);
console.info(outbox.lines.join("\n"));
console.info(`outbox plus pg-boss relay adds: ${String(relay.total)} lines`);
console.info(
  `estimates, not measured: scheduler ${String(ESTIMATED_MISSING_CAPABILITY_LINES.scheduler)}, ` +
    `retention ${String(ESTIMATED_MISSING_CAPABILITY_LINES.retention)}`,
);
console.info(
  `ratio outbox / pg-boss: ${comparison.ratioMeasured.toFixed(2)} measured, ` +
    `${comparison.ratioWithEstimates.toFixed(2)} with the estimates ` +
    `(rule: at most ${String(MAX_OWNED_CODE_RATIO)}, ${comparison.passes ? "met" : "not met"})`,
);
