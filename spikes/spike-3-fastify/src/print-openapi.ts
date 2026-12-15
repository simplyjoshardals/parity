// `pnpm --filter @parity/spike-3 openapi` prints the generated OpenAPI document to stdout.
import { buildContractApp } from "./contract-app.ts";

const app = buildContractApp();
await app.ready();
process.stdout.write(`${JSON.stringify(app.swagger(), null, 2)}\n`);
await app.close();
