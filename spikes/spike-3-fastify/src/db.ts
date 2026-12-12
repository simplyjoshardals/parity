// Spike 3B (T0b.2): the spike's own Prisma client, generated from prisma/schema.prisma (the four
// Better Auth tables). It is NOT @parity/db: that package holds the project's schema, and the
// placeholder auth tables there are replaced in T0b.3. Same wiring as packages/db/src/client.ts:
// Prisma 7 talks to Postgres through a driver adapter, and the URL goes to the adapter.
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

export { PrismaClient };

export function createSpikePrismaClient(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}
