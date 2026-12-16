// Spike 3F (T0b.6): starts the capture endpoint for real provider webhooks.
//   pnpm --filter @parity/spike-3 capture:serve
// Then point a tunnel at its port (docs/SETUP.md, "3F"). It reads the environment once, here, through
// capture-server.ts, and refuses to start on a bad value.
import { fileURLToPath } from "node:url";
import { createCaptureServer, describeCaptureEnvError, parseCaptureEnv } from "./capture-server.js";

const parsed = parseCaptureEnv(process.env);
if (!parsed.ok) {
  for (const error of parsed.errors) console.error(describeCaptureEnvError(error));
  process.exit(1);
}

// Where the tests read from: test/fixtures/real/captures, next to this package's tests.
const dir = fileURLToPath(new URL("../test/fixtures/real/captures/", import.meta.url));
const server = createCaptureServer({ dir, token: parsed.token, port: parsed.port });

server.listen(parsed.port, parsed.host, () => {
  console.info(`Capture endpoint on http://${parsed.host}:${parsed.port}, writing to ${dir}`);
  console.info("Paths: /capture/paystack/<token> and /capture/flutterwave/<token>");
});

function shutdown(): void {
  server.close(() => process.exit(0));
  // A provider holding a connection open must not keep the process alive for long.
  setTimeout(() => process.exit(0), 2_000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
