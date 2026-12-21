// Spike 2D (T0b.12): which declarations count as "queue code the team would own" on each path, and
// the numbers of the decision rule. The rule and the two estimates below were written BEFORE any
// outbox code existed or was counted, and are not to be tuned after the numbers are known.
//
// Principle for both lists: everything a real app would own for the queue layer (enqueue, delivery,
// crash recovery, retry, backoff, dead letter, requeue, and for pg-boss the install and grants).
// Left out on BOTH sides: the shared business handler (src/handlers.ts), the ops job counts (not
// built on the outbox side), test probes, and the negative controls. The pg-boss library itself
// is not counted, which favours pg-boss, and the outbox side has no such library.

export interface CountSpec {
  /** Relative to the spike's folder. */
  readonly file: string;
  /** Top-level declaration names. */
  readonly names: readonly string[];
}

/** pg-boss with transactional enqueue: what 2A to 2C made us write around the library. */
export const PGBOSS_PATH: readonly CountSpec[] = [
  {
    file: "src/enqueue.ts",
    names: [
      "OrderJobPayload",
      "EnqueueError",
      "EnqueueResult",
      "EnqueueOptions",
      "EnqueueFailure",
      "messageOf",
      "classify",
      "createOrderWithJob",
    ],
  },
  {
    file: "src/validate.ts",
    names: [
      "UUID",
      "isUuid",
      "Dedupe",
      "DedupeError",
      "DedupeResult",
      "MAX_DEDUPE_KEY_LENGTH",
      "parseDedupe",
    ],
  },
  {
    file: "src/requeue.ts",
    names: [
      "RequeueParams",
      "RequeueError",
      "RequeueResult",
      "RequeueAbort",
      "messageOf",
      "requeueDeadLetter",
    ],
  },
  {
    file: "src/queue.ts",
    names: [
      "BOSS_SCHEMA",
      "QUEUE_NAME",
      "BossHandle",
      "QueueSpec",
      "startBoss",
      "BOSS_MODES",
      "BossMode",
      "BossModeFlags",
      "BOSS_MODE_FLAGS",
      "ModeOptions",
      "DEFAULT_POOL",
      "createBossForMode",
    ],
  },
  {
    file: "src/privileges.ts",
    names: [
      "RuntimeGroup",
      "TablePrivilege",
      "TableGrant",
      "SCHEMA_USAGE_ROLES",
      "PGBOSS_TABLE_GRANTS",
      "buildGrantStatements",
      "ProvisionParams",
      "ProvisionResult",
      "provisionPgBoss",
    ],
  },
];

/** The outbox that runs the work itself. */
export const OUTBOX_PATH: readonly CountSpec[] = [
  {
    file: "src/outbox.ts",
    names: [
      "OUTBOX_TOPIC",
      "OUTBOX_STATES",
      "OutboxState",
      "OUTBOX_DDL",
      "prepareOutboxTable",
      "clearOutbox",
      "OutboxEnqueueError",
      "OutboxEnqueueResult",
      "OutboxEnqueueOptions",
      "classify",
      "createOrderWithOutbox",
    ],
  },
  {
    file: "src/outbox-relay.ts",
    names: [
      "ClaimedRow",
      "DatabaseError",
      "RelayError",
      "databaseError",
      "ClaimResult",
      "claimBatch",
      "ClaimRef",
      "FinishResult",
      "completeRow",
      "FailResult",
      "failRow",
      "ReapResult",
      "reapExpired",
      "OutboxRequeueParams",
      "OutboxRequeueError",
      "OutboxRequeueResult",
      "requeueDead",
      "OutboxHandler",
      "OutboxEvent",
      "OutboxWorkerOptions",
      "OutboxWorker",
      "StartWorkerResult",
      "startOutboxWorker",
    ],
  },
  {
    file: "src/outbox-policy.ts",
    names: [
      "OutboxPolicy",
      "ClaimSettings",
      "OUTBOX_CRASH_LEASE_SECONDS",
      "MAX_BATCH_SIZE",
      "MAX_ERROR_LENGTH",
      "TOPIC",
      "PolicyError",
      "TopicError",
      "TopicResult",
      "ClaimSettingsResult",
      "PolicyResult",
      "parseTopic",
      "invalid",
      "parseClaimSettings",
      "parseOutboxPolicy",
      "toRetryPolicy",
      "FailureDecision",
      "DecisionResult",
      "decideAfterFailure",
      "describeFailure",
    ],
  },
];

/** What the fallback (outbox plus pg-boss relay) adds on top of the outbox. Not part of the rule. */
export const BOSS_RELAY_PATH: readonly CountSpec[] = [
  {
    file: "src/outbox-deliver-boss.ts",
    names: ["BossRelayOptions", "DEDUPE_WINDOW_SECONDS", "createBossRelayHandler"],
  },
];

// ---------------------------------------------------------------------------------------------
// The decision rule (fixed before the run). Choose the outbox over pg-boss with transactional
// enqueue only if ALL of these hold; otherwise pg-boss stays.
//   1. The outbox passes scenarios 2 to 4 of the Spike 2 plan, including a crash on the last
//      attempt and disjoint claims under SKIP LOCKED, and the relay's crash window is absorbed.
//   2. Its owned code, plus the estimate below for what the build plan needs and the spike did not
//      build, is at most MAX_OWNED_CODE_RATIO times the pg-boss path's owned code.
//   3. Its enqueue transaction p95 and its drain throughput are not worse than pg-boss's by more
//      than MAX_PERFORMANCE_REGRESSION (a fraction).
// "Outbox plus pg-boss relay" is chosen only if a pg-boss scenario fails. None did (2A to 2C).
// ---------------------------------------------------------------------------------------------

export const MAX_OWNED_CODE_RATIO = 1.5;
export const MAX_PERFORMANCE_REGRESSION = 0.25;

/**
 * Lines the outbox would still need for what the build plan assigns to pg-boss and Spike 2 never
 * built. Estimates, labelled as such wherever they appear. T9.3 needs "a pg-boss schedule per
 * provider"; the outbox would need a small scheduler. Done rows pile up: pg-boss has retention.
 */
export const ESTIMATED_MISSING_CAPABILITY_LINES = {
  scheduler: 80,
  retention: 20,
} as const;

export interface OwnedCodeComparison {
  readonly pgBossLines: number;
  readonly outboxLines: number;
  readonly outboxWithEstimatesLines: number;
  readonly ratioMeasured: number;
  readonly ratioWithEstimates: number;
  /** Condition 2 of the rule, on the ratio WITH the estimates. */
  readonly passes: boolean;
}

export function compareOwnedCode(pgBossLines: number, outboxLines: number): OwnedCodeComparison {
  const estimates =
    ESTIMATED_MISSING_CAPABILITY_LINES.scheduler + ESTIMATED_MISSING_CAPABILITY_LINES.retention;
  const withEstimates = outboxLines + estimates;
  const ratio = (lines: number): number => (pgBossLines === 0 ? Infinity : lines / pgBossLines);
  return {
    pgBossLines,
    outboxLines,
    outboxWithEstimatesLines: withEstimates,
    ratioMeasured: ratio(outboxLines),
    ratioWithEstimates: ratio(withEstimates),
    passes: ratio(withEstimates) <= MAX_OWNED_CODE_RATIO,
  };
}
