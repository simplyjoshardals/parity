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
  // READ COMMITTED is Postgres' default; it is passed explicitly because strategy 1 depends on it
  // (see for-update-ordered.ts). Prisma's default interactive-transaction limits stay as they are:
  // a transaction that outlives them is a finding (transaction_timeout), not something to hide.
  return prisma.$transaction((tx) => strategy.run(tx, input), {
    isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  });
}
