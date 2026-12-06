import type { FastifyPluginAsync } from "fastify";
import { ProblemError } from "../../problem.js";

// Liveness and readiness are different questions:
//   /healthz  is the process alive and answering?  Never touches a dependency.
//   /readyz   can it do its job right now?         Runs the readiness checks (the database).
// An orchestrator restarts a process that fails liveness, and only stops sending traffic to one
// that fails readiness. Mixing them up restart-loops a healthy API during a database blip.
//
// Both sit at the root, outside /api/v1, and the proxy forwards only /api/* (T0.13), so they are
// for the orchestrator and for you on localhost, not for the internet.

export type ReadinessCheck = {
  readonly name: string;
  /** Resolves when healthy and rejects when not. The message is logged, so it must hold no secret. */
  readonly check: () => Promise<void>;
};

export type HealthRoutesOptions = {
  readonly readiness: readonly ReadinessCheck[];
  readonly timeoutMs: number;
};

async function runWithTimeout(check: () => Promise<void>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    await Promise.race([Promise.resolve().then(check), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export const healthRoutes: FastifyPluginAsync<HealthRoutesOptions> = async (app, options) => {
  app.get("/healthz", async (_request, reply) => {
    void reply.header("Cache-Control", "no-store");
    return { status: "ok" };
  });

  app.get("/readyz", async (request, reply) => {
    void reply.header("Cache-Control", "no-store");

    const results = await Promise.allSettled(
      options.readiness.map((entry) => runWithTimeout(entry.check, options.timeoutMs)),
    );

    const failed: string[] = [];
    const checks: Record<string, "ok"> = {};
    results.forEach((result, index) => {
      const name = options.readiness[index]?.name ?? "unknown";
      if (result.status === "fulfilled") {
        checks[name] = "ok";
        return;
      }
      failed.push(name);
      const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
      request.log.warn({ check: name, reason }, "readiness check failed");
    });

    if (failed.length > 0) {
      throw new ProblemError("SERVICE_UNAVAILABLE", `Not ready: ${failed.join(", ")}.`);
    }
    return { status: "ok", checks };
  });
};
