// Spike 2D (T0b.12): the same business handler as src/handlers.ts, for an outbox row instead of a
// pg-boss job. It calls the same parseOrderPayload and applyEffectOnce, so both paths run exactly the
// same business logic and the comparison is only about the queue. The hooks are the same ones too.
import type { PrismaClient } from "./db.js";
import {
  applyEffectOnce,
  parseOrderPayload,
  type AttemptInfo,
  type HandlerHooks,
} from "./handlers.js";
import type { OutboxHandler } from "./outbox-relay.js";

export function createOutboxOrderHandler(
  prisma: PrismaClient,
  hooks: HandlerHooks = {},
): OutboxHandler {
  return async (row) => {
    const payload = parseOrderPayload(row.payload);
    if (!payload.ok) throw new Error(payload.reason);

    const info: AttemptInfo = {
      jobId: row.id,
      ref: payload.value.ref,
      retryCount: row.attempts - 1,
      at: Date.now(),
    };
    hooks.onAttempt?.(info);
    await hooks.beforeEffect?.(info);
    const applied = await applyEffectOnce(prisma, info.ref);
    await hooks.afterEffect?.({ ...info, applied });
  };
}
