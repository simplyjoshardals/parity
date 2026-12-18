import type { StrategyName } from "../types.js";
import { advisoryLock } from "./advisory-lock.js";
import { controlNoLock, controlUnorderedLocks } from "./controls.js";
import { forUpdateOrdered } from "./for-update-ordered.js";
import { indexOnly } from "./index-only.js";
import { optimisticVersion } from "./optimistic-version.js";
import { serializableRetry } from "./serializable-retry.js";
import type { Strategy } from "./types.js";

const STRATEGIES: Readonly<Record<StrategyName, Strategy>> = {
  "for-update-ordered": forUpdateOrdered,
  "optimistic-version": optimisticVersion,
  "serializable-retry": serializableRetry,
  "index-only": indexOnly,
  "advisory-lock": advisoryLock,
  "control-unordered-locks": controlUnorderedLocks,
  "control-no-lock": controlNoLock,
};

export function getStrategy(name: StrategyName): Strategy {
  return STRATEGIES[name];
}
