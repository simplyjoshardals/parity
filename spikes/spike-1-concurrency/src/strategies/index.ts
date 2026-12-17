import type { StrategyName } from "../types.js";
import { controlNoLock, controlUnorderedLocks } from "./controls.js";
import { forUpdateOrdered } from "./for-update-ordered.js";
import type { Strategy } from "./types.js";

const STRATEGIES: Readonly<Record<StrategyName, Strategy>> = {
  "for-update-ordered": forUpdateOrdered,
  "control-unordered-locks": controlUnorderedLocks,
  "control-no-lock": controlNoLock,
};

export function getStrategy(name: StrategyName): Strategy {
  return STRATEGIES[name];
}
