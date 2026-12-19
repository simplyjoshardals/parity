// Spike 2 (T0b.9): the spike's own Prisma client, generated from prisma/schema.prisma (the one
// spike_order table). It is NOT @parity/db. Prisma 7 talks to Postgres through a driver adapter,
// and the URL goes to the adapter.
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "./generated/prisma/client.js";

export { Prisma, PrismaClient };
export type Tx = Prisma.TransactionClient;

/**
 * Prisma's pool is separate from pg-boss's (src/queue.ts). The pool size is explicit because
 * ARCHITECTURE.md 3.6 asks for every pool to be sized on purpose. A test that reads from the
 * outside while a transaction is open needs at least 2 connections, so the default is 8.
 */
export function createSpikePrismaClient(connectionString: string, poolSize = 8): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString, max: poolSize }) });
}
