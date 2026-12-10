import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "@parity/db";

// Starts the REAL worker process against the scratch database, as the worker login, sends it a real
// SIGTERM and checks the acceptance criteria: it exits with code 0 in under 5 seconds and takes its
// heartbeat row with it.
//
// Skips itself when SUITE_WORKER_DATABASE_URL is not set (plain `pnpm test`), and on Windows, where
// Node cannot deliver SIGTERM: kill() there ends the process at once and no handler runs. CI runs it
// on Linux. On Windows, press Ctrl+C in `pnpm --filter @parity/worker start` instead: that is
// SIGINT, which goes through the same shutdown code.

const url = process.env["SUITE_WORKER_DATABASE_URL"];
const canRun = Boolean(url) && process.platform !== "win32";
const prisma = url ? createPrismaClient(url) : undefined;
const workerRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let child: ChildProcess | undefined;

afterAll(async () => {
  if (child && child.exitCode === null) child.kill("SIGKILL");
  // If the test failed before the worker could clean up, do it here so no row is left behind.
  if (prisma && child?.pid) {
    await prisma.$executeRaw`DELETE FROM worker_heartbeat WHERE details->>'pid' = ${String(child.pid)}`;
  }
  await prisma?.$disconnect();
});

/** Resolves when the worker logs its "worker started" line. */
function waitForStarted(proc: ChildProcess, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("the worker did not report started")),
      timeoutMs,
    );
    if (!proc.stdout) {
      reject(new Error("no stdout"));
      return;
    }
    createInterface({ input: proc.stdout }).on("line", (line) => {
      if (line.includes('"worker started"')) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the worker exited early with code ${String(code)}`));
    });
  });
}

describe.skipIf(!canRun)("the worker process", () => {
  it("writes a heartbeat row, and on SIGTERM exits 0 in under 5 seconds and removes it", async () => {
    if (!prisma || !url) throw new Error("SUITE_WORKER_DATABASE_URL is not set");
    child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: workerRoot,
      env: { ...process.env, WORKER_DATABASE_URL: url, LOG_LEVEL: "info" },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const exited = new Promise<number | null>((resolve) => child?.on("exit", resolve));

    await waitForStarted(child, 20_000);
    const pid = String(child.pid);
    const before = await prisma.$queryRaw<{ worker_id: string }[]>`
      SELECT worker_id FROM worker_heartbeat WHERE details->>'pid' = ${pid}`;
    expect(before).toHaveLength(1);

    const sentAt = Date.now();
    child.kill("SIGTERM");
    const code = await exited;
    const tookMs = Date.now() - sentAt;

    expect(code).toBe(0);
    expect(tookMs).toBeLessThan(5_000);
    const after = await prisma.$queryRaw<{ worker_id: string }[]>`
      SELECT worker_id FROM worker_heartbeat WHERE details->>'pid' = ${pid}`;
    expect(after).toHaveLength(0);
  }, 40_000);
});
