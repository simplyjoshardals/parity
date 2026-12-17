import type { Tx } from "../db.js";
import type { AttemptOutcome, Leg, StrategyName } from "../types.js";

export type AttemptInput = {
  /** Distinct record ids, in the random order they were picked. */
  readonly recordIds: readonly string[];
  readonly leg: Leg;
};

/**
 * A strategy runs INSIDE one interactive transaction that the caller opens and commits. It returns
 * an outcome for the expected answers ("already matched") and THROWS for database errors, which
 * roll the transaction back; the caller classifies those. T0b.8 adds the other strategies as more
 * files that implement this type.
 */
export type Strategy = {
  readonly name: StrategyName;
  /** `control` strategies are broken on purpose, to prove the harness can see the failure. */
  readonly kind: "candidate" | "control";
  readonly run: (tx: Tx, input: AttemptInput) => Promise<AttemptOutcome>;
};
