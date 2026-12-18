import type { Tx } from "../db.js";
import type { AttemptErrorKind, AttemptOutcome, Leg, StrategyName } from "../types.js";

export type AttemptInput = {
  /** Distinct record ids, in the random order they were picked. */
  readonly recordIds: readonly string[];
  readonly leg: Leg;
};

/**
 * A strategy runs INSIDE one interactive transaction that the caller opens and commits. It returns
 * an outcome for the expected answers ("already matched") and THROWS for database errors, which
 * roll the transaction back; the caller classifies those. Each strategy is one file that implements
 * this type (T0b.7 wrote the first, T0b.8 the rest).
 */
export type Strategy = {
  readonly name: StrategyName;
  /** `control` strategies are broken on purpose, to prove the harness can see the failure. */
  readonly kind: "candidate" | "control";
  /** The isolation level of the attempt's transaction. src/attempt.ts passes it to Prisma. */
  readonly isolation: "ReadCommitted" | "Serializable";
  /**
   * Error kinds that are this strategy's normal way of losing a race, so a run is not failed for
   * them. They are still counted and printed: the index-only strategy hands every loser a unique
   * violation, and the cost of those rolled-back attempts is part of what is being measured.
   * Empty for every other strategy: any error ending an attempt is a defect there.
   */
  readonly expectedFailures: readonly AttemptErrorKind[];
  readonly run: (tx: Tx, input: AttemptInput) => Promise<AttemptOutcome>;
};
