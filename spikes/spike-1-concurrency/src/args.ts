// Command-line options of the harness, validated at the boundary. Pure: it takes the argument list
// in and returns a typed result, so a bad flag is an error message and never a stack trace.
import { parseArgs } from "node:util";
import { LEGS, STRATEGY_NAMES, type Leg, type StrategyName } from "./types.js";
import { MAX_SET_SIZE } from "./rng.js";

export type HarnessConfig = {
  readonly strategy: StrategyName;
  /** One full run per entry: the same attempts, with this many worker processes. */
  readonly workerCounts: readonly number[];
  /** Attempts per worker count (spread over all its workers), not per worker. */
  readonly attempts: number;
  /** Attempts between two resets of the match tables. */
  readonly roundSize: number;
  /** Number of seeded source records. Fewer records means more contention. */
  readonly pool: number;
  readonly indexOn: boolean;
  readonly seed: number;
  readonly leg: Leg;
  readonly maxRetries: number;
  readonly json: boolean;
  /** Print the table as markdown (for RESULT.md) instead of fixed-width text. */
  readonly markdown: boolean;
};

export const DEFAULT_CONFIG: HarnessConfig = {
  strategy: "for-update-ordered",
  workerCounts: [2, 4, 8, 16],
  attempts: 10_000,
  roundSize: 500,
  pool: 1_000,
  indexOn: true,
  seed: 1,
  leg: "internal_to_provider",
  maxRetries: 5,
  json: false,
  markdown: false,
};

export type ParseArgsResult =
  | { readonly kind: "config"; readonly config: HarnessConfig }
  | { readonly kind: "help" }
  | { readonly kind: "error"; readonly errors: readonly string[] };

export const USAGE = `Usage: pnpm --filter @parity/spike-1 spike:run [options]

  --strategy <name>   ${STRATEGY_NAMES.join(" | ")}   (default ${DEFAULT_CONFIG.strategy})
  --workers <list>    worker counts, comma separated, 1 to 64 each   (default ${DEFAULT_CONFIG.workerCounts.join(",")})
  --attempts <n>      attempts per worker count, shared by its workers   (default ${DEFAULT_CONFIG.attempts})
  --round-size <n>    attempts between resets of the match tables   (default ${DEFAULT_CONFIG.roundSize})
  --pool <n>          source records to seed, ${MAX_SET_SIZE} to 100000   (default ${DEFAULT_CONFIG.pool})
  --index <on|off>    keep or drop the unique index match_item_one_active_per_leg   (default on)
  --seed <n>          seed for the record picks   (default ${DEFAULT_CONFIG.seed})
  --leg <name>        ${LEGS.join(" | ")}   (default ${DEFAULT_CONFIG.leg})
  --max-retries <n>   retries of a deadlock or serialization failure, 0 to 20   (default ${DEFAULT_CONFIG.maxRetries})
  --json              print the summaries as JSON on stdout and nothing else
  --markdown          print the table as a markdown table (cannot be combined with --json)
  --help
`;

function parseInteger(
  name: string,
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  errors: string[],
): number {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw.trim())) {
    errors.push(`--${name} must be a whole number (got "${raw}").`);
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    errors.push(`--${name} must be between ${min} and ${max} (got ${raw}).`);
    return fallback;
  }
  return value;
}

function parseWorkerCounts(raw: string | undefined, errors: string[]): readonly number[] {
  if (raw === undefined) return DEFAULT_CONFIG.workerCounts;
  const counts: number[] = [];
  for (const part of raw.split(",")) {
    const text = part.trim();
    if (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > 64) {
      errors.push(`--workers must list whole numbers from 1 to 64 (got "${text}").`);
      return DEFAULT_CONFIG.workerCounts;
    }
    counts.push(Number(text));
  }
  if (new Set(counts).size !== counts.length) {
    errors.push("--workers must not repeat a count.");
    return DEFAULT_CONFIG.workerCounts;
  }
  return counts;
}

export function parseHarnessArgs(argv: readonly string[]): ParseArgsResult {
  let values: Record<string, string | boolean | undefined>;
  try {
    values = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        strategy: { type: "string" },
        workers: { type: "string" },
        attempts: { type: "string" },
        "round-size": { type: "string" },
        pool: { type: "string" },
        index: { type: "string" },
        seed: { type: "string" },
        leg: { type: "string" },
        "max-retries": { type: "string" },
        json: { type: "boolean" },
        markdown: { type: "boolean" },
        help: { type: "boolean" },
      },
    }).values;
  } catch (error) {
    return { kind: "error", errors: [error instanceof Error ? error.message : "bad arguments"] };
  }
  if (values["help"] === true) return { kind: "help" };

  const errors: string[] = [];
  const text = (key: string): string | undefined => {
    const value = values[key];
    return typeof value === "string" ? value : undefined;
  };

  const strategyRaw = text("strategy");
  let strategy = DEFAULT_CONFIG.strategy;
  if (strategyRaw !== undefined) {
    const found = STRATEGY_NAMES.find((name) => name === strategyRaw);
    if (found) strategy = found;
    else
      errors.push(`--strategy must be one of ${STRATEGY_NAMES.join(", ")} (got "${strategyRaw}").`);
  }

  const legRaw = text("leg");
  let leg: Leg = DEFAULT_CONFIG.leg;
  if (legRaw !== undefined) {
    const found = LEGS.find((name) => name === legRaw);
    if (found) leg = found;
    else errors.push(`--leg must be one of ${LEGS.join(", ")} (got "${legRaw}").`);
  }

  const indexRaw = text("index");
  let indexOn = DEFAULT_CONFIG.indexOn;
  if (indexRaw !== undefined) {
    if (indexRaw === "on") indexOn = true;
    else if (indexRaw === "off") indexOn = false;
    else errors.push(`--index must be on or off (got "${indexRaw}").`);
  }

  const workerCounts = parseWorkerCounts(text("workers"), errors);
  const attempts = parseInteger(
    "attempts",
    text("attempts"),
    DEFAULT_CONFIG.attempts,
    1,
    1_000_000,
    errors,
  );
  const roundSize = parseInteger(
    "round-size",
    text("round-size"),
    DEFAULT_CONFIG.roundSize,
    1,
    1_000_000,
    errors,
  );
  const pool = parseInteger(
    "pool",
    text("pool"),
    DEFAULT_CONFIG.pool,
    MAX_SET_SIZE,
    100_000,
    errors,
  );
  const seed = parseInteger("seed", text("seed"), DEFAULT_CONFIG.seed, 0, 4_294_967_295, errors);
  const maxRetries = parseInteger(
    "max-retries",
    text("max-retries"),
    DEFAULT_CONFIG.maxRetries,
    0,
    20,
    errors,
  );

  // Every worker needs at least one attempt in every round.
  const largestRound = Math.min(roundSize, attempts);
  const mostWorkers = Math.max(...workerCounts);
  if (mostWorkers > largestRound) {
    errors.push(
      `Every worker needs at least one attempt per round: ${mostWorkers} workers do not fit in a round of ${largestRound} attempts.`,
    );
  }

  if (values["json"] === true && values["markdown"] === true) {
    errors.push("--json and --markdown cannot be combined: pick one output format.");
  }

  if (errors.length > 0) return { kind: "error", errors };
  return {
    kind: "config",
    config: {
      strategy,
      workerCounts,
      attempts,
      roundSize,
      pool,
      indexOn,
      seed,
      leg,
      maxRetries,
      json: values["json"] === true,
      markdown: values["markdown"] === true,
    },
  };
}

/** Splits the attempts of one worker count into rounds: full rounds, then the remainder. */
export function planRounds(attempts: number, roundSize: number): number[] {
  const rounds: number[] = [];
  for (let left = attempts; left > 0; left -= roundSize) rounds.push(Math.min(roundSize, left));
  return rounds;
}

/** Spreads one round over the workers as evenly as it divides: the first workers take the rest. */
export function splitAcrossWorkers(total: number, workers: number): number[] {
  const base = Math.floor(total / workers);
  const extra = total % workers;
  return Array.from({ length: workers }, (_, index) => base + (index < extra ? 1 : 0));
}
