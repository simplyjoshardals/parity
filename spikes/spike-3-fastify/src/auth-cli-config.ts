// Read ONLY by the Better Auth CLI, to generate prisma/schema.prisma (see docs/SETUP.md, "Spike 3").
// The CLI needs the config, not a working database, so the client is a stand-in that is never used.
import type { PrismaClient } from "./generated/prisma/client.js";
import { createAuth } from "./auth.js";

export const auth = createAuth({
  prisma: {} as PrismaClient,
  secret: "cli-generation-only-not-a-real-secret",
  baseURL: "http://localhost",
});
