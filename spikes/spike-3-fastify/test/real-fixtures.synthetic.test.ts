// Spike 3F (T0b.6): the fixture checks, run over captures made right here, NOT over anything a provider
// sent. The bodies are made up and signed with made-up secrets by the documented algorithms, then sent
// through the real capture endpoint and read back from disk like the real ones will be. This proves two
// things before any real capture exists: the capture endpoint keeps the bytes it was sent, and the checks
// in real-fixture-suite.ts pass on well-formed data and are written to fail on the control cases.
// It proves nothing about what Paystack and Flutterwave really send: that is real-fixtures.test.ts.
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  BODY_EXTENSION,
  META_EXTENSION,
  parseCaptureMeta,
  sha256Hex,
} from "../src/capture-record.js";
import { createCaptureServer } from "../src/capture-server.js";
import { defineRealFixtureSuite, missingCaptureKinds } from "./real-fixture-suite.js";
import { loadCaptures, loadSecrets } from "./real-fixtures.js";

const TOKEN = "synthetic-token-0123456789";
const SECRET_A = "whsec_SYNTHETIC_secret_a_000000000000";
const SECRET_B = "whsec_SYNTHETIC_secret_b_000000000000";
const LEGACY_KEY = "sk_test_SYNTHETIC_not_a_real_key";
const FLUTTERWAVE_HASH = "SYNTHETIC-secret-hash-0000000001";

const root = mkdtempSync(join(tmpdir(), "spike3f-synthetic-"));
const capturesDir = join(root, "captures");
const secretsFile = join(root, "secrets.json");

// Bytes a re-serialising parser would change: padding, a CRLF line break, `50.00` and `1.50` (numbers
// that lose their trailing zero), and an escaped character.
const paystackBody = (reference: string, id: number): Buffer =>
  Buffer.from(
    `{ "event": "charge.success",\r\n  "data": { "id": ${id}, "reference": "${reference}", "status": "success", "amount": 5000, "currency": "NGN", "fees": 1.50, "paid_at": "2026-12-16T09:15:00.000Z", "customer": { "email": "synthetic@example.com", "note": "Ad\\u00e9 \\"Test\\"" } } }`,
    "utf8",
  );

const flutterwaveBody = Buffer.from(
  `{ "id": "wbk_SYNTHETIC0001", "timestamp": ${Date.now() - 2000}, "type": "charge.completed",\n  "data": { "id": "chg_SYNTHETIC0001", "reference": "ref-synthetic-1", "status": "succeeded", "amount": 50.00, "currency": "NGN" } }`,
  "utf8",
);

function paystackHeader(body: Buffer, t: number, secrets: readonly string[]): string {
  const entries = secrets.map((secret, index) => {
    const mac = createHmac("sha512", secret).update(`${t}.`).update(body).digest("hex");
    return `v1=kid${index + 1}:${mac}`;
  });
  return `t=${t},${entries.join(",")}`;
}

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

const server = createCaptureServer({
  dir: capturesDir,
  token: TOKEN,
  port: 0,
  log: () => undefined,
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as AddressInfo).port;
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});

async function post(
  provider: "paystack" | "flutterwave",
  body: Buffer,
  headers: Record<string, string>,
): Promise<number> {
  const response = await fetch(`http://127.0.0.1:${port}/capture/${provider}/${TOKEN}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
  return response.status;
}

const first = paystackBody("synthetic-ref-1", 4099260516);
const second = paystackBody("synthetic-ref-2", 4099260517);
const third = paystackBody("synthetic-ref-3", 4099260518);
const delivered: number[] = [];
delivered.push(
  // 1. A normal delivery, with the deprecated header next to the current one.
  await post("paystack", first, {
    "paystack-signature": paystackHeader(first, nowSeconds(), [SECRET_A]),
    "x-paystack-signature": createHmac("sha512", LEGACY_KEY).update(first).digest("hex"),
  }),
  // 2. The same event again, signed again a moment later (a resend).
  await post("paystack", first, {
    "paystack-signature": paystackHeader(first, nowSeconds() + 1, [SECRET_A]),
    "x-paystack-signature": createHmac("sha512", LEGACY_KEY).update(first).digest("hex"),
  }),
  // 3. A delivery during a rotation overlap: signed by both secrets.
  await post("paystack", second, {
    "paystack-signature": paystackHeader(second, nowSeconds(), [SECRET_A, SECRET_B]),
  }),
  // 4 and 5. Flutterwave v4, and v3.
  await post("flutterwave", flutterwaveBody, {
    "flutterwave-signature": createHmac("sha256", FLUTTERWAVE_HASH)
      .update(flutterwaveBody)
      .digest("base64"),
  }),
  await post("flutterwave", flutterwaveBody, { "verif-hash": FLUTTERWAVE_HASH }),
  // 6. A delivery that arrives with credentials a tunnel or proxy added: they must not be kept.
  await post("paystack", third, {
    "paystack-signature": paystackHeader(third, nowSeconds(), [SECRET_A]),
    authorization: "Bearer synthetic-credential",
    cookie: "session=synthetic-credential",
  }),
);

writeFileSync(
  secretsFile,
  JSON.stringify({
    paystackSigningSecrets: [SECRET_A, SECRET_B],
    flutterwaveSecretHashes: [FLUTTERWAVE_HASH],
  }),
);

describe("the capture endpoint, as the fixtures will be made", () => {
  it("answered 200 to every delivery", () => {
    expect(delivered).toEqual([200, 200, 200, 200, 200, 200]);
  });

  it("stored the body byte for byte, CRLF and all, and recorded its size and hash", () => {
    const loaded = loadCaptures(capturesDir);
    expect(loaded.problems).toEqual([]);
    expect(loaded.captures).toHaveLength(6);
    const stored = loaded.captures.find((capture) => capture.body.includes(Buffer.from("\r\n")));
    expect(stored?.body.equals(first)).toBe(true);
    expect(stored?.meta.bodySha256).toBe(sha256Hex(first));
  });

  it("kept the signature headers and left out credentials and the token", () => {
    const captures = loadCaptures(capturesDir).captures.filter(
      (capture) => capture.meta.provider === "paystack",
    );
    expect(captures).toHaveLength(4);
    for (const capture of captures) {
      expect(Object.keys(capture.meta.headers)).toContain("paystack-signature");
      expect(capture.meta.path).toBe("/capture/paystack");
      // The token is in the URL the provider called, and must not be in anything that gets committed.
      expect(JSON.stringify(capture.meta)).not.toContain(TOKEN);
    }
    const withCredentials = captures.find((capture) => capture.body.equals(third));
    expect(withCredentials).toBeDefined();
    const names = Object.keys(withCredentials?.meta.headers ?? {});
    expect(names).not.toContain("authorization");
    expect(names).not.toContain("cookie");
    expect(JSON.stringify(withCredentials?.meta)).not.toContain("synthetic-credential");
  });

  it("notices a body that was changed after the capture", () => {
    const tampered = join(root, "tampered");
    mkdirSync(tampered);
    const base = "paystack-20261216T000000000Z-001";
    const original = loadCaptures(capturesDir).captures.find(
      (capture) => capture.meta.provider === "paystack",
    );
    expect(original).toBeDefined();
    writeFileSync(join(tampered, `${base}${META_EXTENSION}`), JSON.stringify(original?.meta));
    // A checkout that converted line endings would do exactly this.
    writeFileSync(
      join(tampered, `${base}${BODY_EXTENSION}`),
      (original?.body ?? Buffer.alloc(0)).toString("utf8").replace(/\r\n/g, "\n"),
    );
    const loaded = loadCaptures(tampered);
    expect(loaded.captures).toEqual([]);
    expect(loaded.problems).toHaveLength(1);
    expect(loaded.problems[0]).toContain("not the captured bytes");
  });

  it("notices a .meta that does not parse, without echoing its content", () => {
    const broken = join(root, "broken");
    mkdirSync(broken);
    writeFileSync(
      join(broken, `x${META_EXTENSION}`),
      '{"provider":"paystack","secret":"do-not-print"}',
    );
    const loaded = loadCaptures(broken);
    expect(loaded.problems).toHaveLength(1);
    expect(loaded.problems.join("")).not.toContain("do-not-print");
    expect(parseCaptureMeta("{").ok).toBe(false);
  });

  it("says exactly what is still missing, so the capture is not called done early", () => {
    const all = loadCaptures(capturesDir).captures;
    expect(missingCaptureKinds(all)).toEqual([]);
    expect(missingCaptureKinds([])).toHaveLength(4);

    const header = (capture: (typeof all)[number], name: string) => capture.meta.headers[name];
    const twoEntries = (capture: (typeof all)[number]) =>
      String(header(capture, "paystack-signature") ?? "").split("v1=").length - 1 >= 2;

    // No rotation delivery.
    expect(missingCaptureKinds(all.filter((capture) => !twoEntries(capture)))).toEqual([
      "a Paystack delivery signed during a rotation overlap (two v1 entries)",
    ]);
    // No resend: keep one delivery of the repeated event.
    const seen = new Set<string>();
    const noResend = all.filter((capture) => {
      if (capture.meta.provider !== "paystack" || !capture.body.equals(first)) return true;
      const keep = !seen.has("first");
      seen.add("first");
      return keep;
    });
    expect(missingCaptureKinds(noResend)).toEqual([
      "the same Paystack event delivered twice (a resend)",
    ]);
    // Flutterwave only as v3.
    expect(
      missingCaptureKinds(
        all.filter((capture) => header(capture, "flutterwave-signature") === undefined),
      ),
    ).toEqual(["a Flutterwave delivery with flutterwave-signature"]);
    // Paystack only with the deprecated header.
    expect(
      missingCaptureKinds(all.filter((capture) => capture.meta.provider === "flutterwave")),
    ).toHaveLength(3);
  });

  it("reads the secrets file, and refuses an API secret key in it without echoing it", () => {
    expect(loadSecrets(secretsFile)).toMatchObject({ ok: true });
    const bad = join(root, "bad-secrets.json");
    writeFileSync(
      bad,
      JSON.stringify({ paystackSigningSecrets: ["sk_test_must_not_be_committed_123"] }),
    );
    const result = loadSecrets(bad);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("must_not_be_committed");
    expect(loadSecrets(join(root, "missing.json"))).toEqual({
      ok: false,
      reason: "the secrets file does not exist",
    });
    expect(readFileSync(secretsFile, "utf8")).toContain("paystackSigningSecrets");
  });
});

defineRealFixtureSuite({
  label: "the fixture checks, over synthetic captures",
  capturesDir,
  secrets: loadSecrets(secretsFile),
  legacySecretKey: LEGACY_KEY,
});
