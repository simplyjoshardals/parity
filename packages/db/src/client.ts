import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

export { PrismaClient };

/**
 * The one place the Prisma client is wired to Postgres. Prisma 7 talks to the database through a
 * driver adapter, and the connection URL goes to the adapter (not to the schema file).
 * Pass the RUNTIME url (DATABASE_URL). The owner login is for the Prisma CLI only.
 */
export function createPrismaClient(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}
