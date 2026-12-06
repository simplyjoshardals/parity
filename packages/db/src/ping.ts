import type { PrismaClient } from "./client.js";

/**
 * The cheapest round trip that proves the pool can reach Postgres and log in. Resolves when it
 * can and rejects with the driver's error when it cannot; callers pass a rejection to
 * classifyDatabaseError. Used by the API's /readyz.
 */
export async function pingDatabase(prisma: Pick<PrismaClient, "$queryRaw">): Promise<void> {
  await prisma.$queryRaw`SELECT 1`;
}
