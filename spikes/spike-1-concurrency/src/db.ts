// Spike 1 (T0b.7): the spike's own Prisma client, generated from prisma/schema.prisma (the three
// spike_* tables). It is NOT @parity/db. Same wiring as spikes/spike-3-fastify/src/db.ts: Prisma 7
// talks to Postgres through a driver adapter, and the URL goes to the adapter.
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "./generated/prisma/client.js";

export { Prisma, PrismaClient };
export type Tx = Prisma.TransactionClient;

/**
 * One worker runs one transaction at a time, so a pool of 2 is plenty (the second connection is
 * only there so a stray query outside a transaction never waits behind one). 16 workers stay far
 * below Postgres' default max_connections of 100.
 */
export function createSpikePrismaClient(connectionString: string, poolSize = 2): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString, max: poolSize }) });
}
