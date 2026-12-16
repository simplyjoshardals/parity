// Spike 3F (T0b.6, scenario 10): the checks over what Paystack and Flutterwave REALLY sent, captured by
// the capture endpoint (docs/SETUP.md, "3F"). Until the captures are committed there is nothing to check
// and the suite skips itself with a note. Once they are, it needs no network, no Docker and no database,
// so it runs in `pnpm test` and in CI, and T8.1 and T8.2 can rely on it.
//
// To print what RESULT.md records (header shapes, identifiers, which Flutterwave reading matched):
//   SPIKE_3F_OBSERVE=1 pnpm --filter @parity/spike-3 exec vitest run real-fixtures.test.ts
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineRealFixtureSuite } from "./real-fixture-suite.js";
import { loadSecrets } from "./real-fixtures.js";

const directory = fileURLToPath(new URL("./fixtures/real/", import.meta.url));
const legacyKey = process.env["SPIKE_3F_PAYSTACK_SECRET_KEY"]?.trim();

defineRealFixtureSuite({
  label: "real signed fixtures (Paystack and Flutterwave, test mode)",
  capturesDir: join(directory, "captures"),
  secrets: loadSecrets(join(directory, "secrets.json")),
  legacySecretKey: legacyKey === undefined || legacyKey === "" ? undefined : legacyKey,
});
