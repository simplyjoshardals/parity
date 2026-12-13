// Spike 3D (T0b.4): gives the live API (`stack:serve`) its tables. Not a test: it lives here because
// it reuses db-setup.ts, which builds the four auth tables from the project's own migrations.
//   pnpm --filter @parity/spike-3 stack:prepare
// It DROPS and recreates user, session, account and verification, so it only ever runs against
// recon_spike3: readSpikeDatabaseUrl refuses any other database before a connection is opened.
import { createSpikePrismaClient } from "../src/db.js";
import { readSpikeDatabaseUrl, rebuildAuthTables } from "./db-setup.js";

let url: string | undefined;
try {
  url = readSpikeDatabaseUrl();
} catch (error) {
  console.error(error instanceof Error ? error.message : "SPIKE_3_DATABASE_URL is invalid.");
  process.exit(1);
}
if (url === undefined) {
  console.error("SPIKE_3_DATABASE_URL is not set. See .env.example.");
  process.exit(1);
}

const prisma = createSpikePrismaClient(url);
try {
  await rebuildAuthTables(prisma);
  console.log("The four auth tables in recon_spike3 were dropped and rebuilt from the migrations.");
} finally {
  await prisma.$disconnect();
}
