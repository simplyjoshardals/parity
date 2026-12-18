// One attempt = one interactive transaction around one strategy. Kept apart from the strategies so
// the isolation level is chosen in one place and visible.
import { Prisma, type PrismaClient } from "./db.js";
import type { AttemptInput, Strategy } from "./strategies/types.js";
import type { AttemptOutcome } from "./types.js";

export function runAttempt(
  prisma: PrismaClient,
  strategy: Strategy,
  input: AttemptInput,
): Promise<AttemptOutcome> {
  // The level comes from the strategy and is always passed explicitly. Strategies 1, 2, 4 and 5 run
  // at READ COMMITTED, Postgres' default, and strategy 1 depends on it (see for-update-ordered.ts).
  // Strategy 3 runs at SERIALIZABLE, which is the whole point of it. Prisma's default
  // interactive-transaction limits stay as they are: a transaction that outlives them is a finding
  // (transaction_timeout), not something to hide.
  return prisma.$transaction((tx) => strategy.run(tx, input), {
    isolationLevel:
      strategy.isolation === "Serializable"
        ? Prisma.TransactionIsolationLevel.Serializable
        : Prisma.TransactionIsolationLevel.ReadCommitted,
  });
}
