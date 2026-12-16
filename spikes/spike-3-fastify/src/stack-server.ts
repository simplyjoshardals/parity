// Spike 3D (T0b.4): starts the spike API on a real port so Caddy can sit in front of it.
//   pnpm --filter @parity/spike-3 stack:serve
// It reads the environment once, here, through stack-env.ts, and refuses to start on a bad value.
import { createAuth } from "./auth.js";
import { createSpikePrismaClient } from "./db.js";
import { buildStackApp } from "./stack-app.js";
import { describeStackEnvError, parseStackEnv } from "./stack-env.js";

const parsed = parseStackEnv(process.env);
if (!parsed.ok) {
  for (const error of parsed.errors) console.error(describeStackEnvError(error));
  process.exit(1);
}
const { config } = parsed;

const prisma = createSpikePrismaClient(config.databaseUrl);
// Sign-up stays ON (the default of createAuth): the stack test creates its own user. The database is the
// throwaway recon_spike3, and T1.1 is where `disableSignUp` is set for the product.
const auth = createAuth({ prisma, secret: config.secret, baseURL: config.publicOrigin });
const app = await buildStackApp({
  auth,
  publicOrigin: config.publicOrigin,
  logger: true,
  trustProxy: config.trustProxy,
  loginLimit: config.loginLimit,
});

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  app.log.info({ signal }, "shutting down");
  await app.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await app.listen({ host: config.host, port: config.port });
} catch (error) {
  // Most often the port is taken. Say so in one line instead of a stack trace.
  console.error(
    `The spike API could not listen on ${config.host}:${config.port}: ${
      error instanceof Error ? error.message : "unknown error"
    }`,
  );
  await prisma.$disconnect();
  process.exit(1);
}
app.log.info(
  `Spike 3D API on ${config.host}:${config.port}. The browser should use ${config.publicOrigin}.`,
);
app.log.info(
  {
    trustProxy: config.trustProxy.kind === "off" ? "off" : config.trustProxy.addresses,
    loginLimit: config.loginLimit,
  },
  "3F settings (SPIKE_3F_TRUST_PROXY, SPIKE_3F_LOGIN_LIMIT)",
);
