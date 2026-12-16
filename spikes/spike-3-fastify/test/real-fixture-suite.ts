// Spike 3F (T0b.6, scenario 10): the checks that run over captured webhooks. They are written once and
// used twice: real-fixtures.test.ts runs them over what Paystack and Flutterwave really sent (committed
// under test/fixtures/real), and real-fixtures.synthetic.test.ts runs them over captures this repo
// makes itself, through the real capture endpoint, so the checks are known to work before a real
// capture exists and keep working when one is added.
//
// What the checks prove on real bytes:
//   - the PRODUCTION verifier accepts a delivery at the time it arrived (the `t.` + raw body construction,
//     the 300-second window), and refuses it with one byte changed, re-serialised, with the wrong
//     secret, with the secret minus its `whsec_` prefix, with `t` changed, and outside the window;
//   - a rotation overlap carries two `v1` entries and either secret alone is enough;
//   - a resent event: what is the same and what differs (the evidence T8.2's dedupe key rests on);
//   - which of three readings of Flutterwave's v4 header the real header matches;
//   - the identifier fields each provider really sends.
// Lines starting `[3F observation]` record facts for RESULT.md. They are not assertions.
import { describe, expect, it } from "vitest";
import {
  probeFlutterwaveSignature,
  verifyFlutterwaveSignature,
  FLUTTERWAVE_V3_HEADER,
  FLUTTERWAVE_V4_HEADER,
} from "../src/flutterwave-signature.js";
import {
  LEGACY_SIGNATURE_HEADER,
  SIGNATURE_HEADER,
  SIGNATURE_TOLERANCE_SECONDS,
  verifyPaystackSignature,
} from "../src/paystack-signature.js";
import type { CaptureMeta } from "../src/capture-record.js";
import { loadCaptures, type RealCapture, type SecretsResult } from "./real-fixtures.js";

export type FixtureSuiteOptions = {
  readonly label: string;
  readonly capturesDir: string;
  readonly secrets: SecretsResult;
  /** The Paystack secret key, for the deprecated header. Never committed: from the environment. */
  readonly legacySecretKey: string | undefined;
};

// Quiet unless asked: SPIKE_3F_OBSERVE=1 prints what RESULT.md records, and nothing else changes.
const OBSERVING = process.env["SPIKE_3F_OBSERVE"] === "1";
const observe = (line: string): void => {
  if (OBSERVING) console.info(`[3F observation] ${line}`);
};

function headerOf(meta: CaptureMeta, name: string): string | readonly string[] | undefined {
  return meta.headers[name];
}

function textHeader(meta: CaptureMeta, name: string): string | undefined {
  const value = headerOf(meta, name);
  return typeof value === "string" ? value : undefined;
}

const receivedSeconds = (meta: CaptureMeta): number =>
  Math.floor(Date.parse(meta.receivedAt) / 1000);

type HeaderShape = { readonly t: number | null; readonly v1Count: number; readonly kids: string[] };

function readHeaderShape(header: string): HeaderShape {
  let t: number | null = null;
  let v1Count = 0;
  const kids: string[] = [];
  for (const part of header.split(",")) {
    const equals = part.indexOf("=");
    if (equals === -1) continue;
    const key = part.slice(0, equals).trim();
    const value = part.slice(equals + 1).trim();
    if (key === "t" && /^\d+$/.test(value)) t = Number(value);
    if (key === "v1") {
      v1Count += 1;
      const colon = value.lastIndexOf(":");
      kids.push(colon === -1 ? "(none)" : value.slice(0, colon));
    }
  }
  return { t, v1Count, kids };
}

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString("utf8")) as unknown;
  } catch {
    return undefined;
  }
}

function readPath(value: unknown, path: string): unknown {
  let current = value;
  for (const key of path.split(".")) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

const PAYSTACK_IDENTIFIERS = [
  "event",
  "data.id",
  "data.reference",
  "data.status",
  "data.amount",
  "data.currency",
  "data.paid_at",
  "data.created_at",
] as const;

const FLUTTERWAVE_IDENTIFIERS = [
  "id",
  "webhook_id",
  "type",
  "timestamp",
  "data.id",
  "data.reference",
  "data.status",
  "data.amount",
  "data.currency",
  "data.created_datetime",
] as const;

/** `path=type:value` for each field that exists and is a plain value. No customer fields are listed. */
function describeIdentifiers(body: Buffer, paths: readonly string[]): string {
  const json = parseJson(body);
  const found: string[] = [];
  for (const path of paths) {
    const value = readPath(json, path);
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      found.push(`${path}=${typeof value}:${String(value)}`);
    }
  }
  return found.length > 0 ? found.join(" ") : "(none of the listed fields)";
}

function flipOneByte(body: Buffer): Buffer {
  const changed = Buffer.from(body);
  const index = Math.floor(changed.length / 2);
  changed[index] = (changed[index] ?? 0) ^ 0x01;
  return changed;
}

/** JSON written out again the way JavaScript does it. Differs from the original unless it was already compact. */
function reserialise(body: Buffer): Buffer | null {
  const json = parseJson(body);
  if (json === undefined) return null;
  const again = Buffer.from(JSON.stringify(json), "utf8");
  return again.equals(body) ? null : again;
}

export function defineRealFixtureSuite(options: FixtureSuiteOptions): void {
  const loaded = loadCaptures(options.capturesDir);
  const empty = loaded.captures.length === 0 && loaded.problems.length === 0;
  if (empty) {
    console.info(
      `[3F] ${options.label}: no captures in ${options.capturesDir}, so these checks are skipped. ` +
        "Capture real webhooks first (docs/SETUP.md, 3F).",
    );
  }

  describe.skipIf(empty)(options.label, () => {
    const secretsOk = options.secrets.ok;
    const secrets = options.secrets.ok
      ? options.secrets.secrets
      : { paystackSigningSecrets: [], flutterwaveSecretHashes: [] };

    it("has every capture intact: a .meta and a .body whose bytes are the captured bytes", () => {
      expect(loaded.problems).toEqual([]);
    });

    it("has the signing secrets file the checks need", () => {
      expect(options.secrets.ok ? "" : options.secrets.reason).toBe("");
    });

    const paystack = loaded.captures.filter((capture) => capture.meta.provider === "paystack");
    const flutterwave = loaded.captures.filter(
      (capture) => capture.meta.provider === "flutterwave",
    );
    const paystackCurrent = paystack.filter(
      (capture) => headerOf(capture.meta, SIGNATURE_HEADER) !== undefined,
    );
    const paystackRotation = paystackCurrent.filter((capture) => {
      const header = textHeader(capture.meta, SIGNATURE_HEADER);
      return header !== undefined && readHeaderShape(header).v1Count >= 2;
    });

    describe.skipIf(!secretsOk)("Paystack: Paystack-Signature", () => {
      for (const capture of paystackCurrent)
        definePaystackChecks(capture, secrets.paystackSigningSecrets);
    });

    describe.skipIf(!secretsOk)("Paystack: rotation overlap", () => {
      for (const capture of paystackRotation) {
        defineRotationChecks(capture, secrets.paystackSigningSecrets);
      }
    });

    describe.skipIf(!secretsOk)("Paystack: deprecated X-Paystack-Signature", () => {
      for (const capture of paystack) defineLegacyChecks(capture, options.legacySecretKey);
    });

    describe.skipIf(!secretsOk)("Paystack: the same event delivered twice", () => {
      defineResendChecks(paystackCurrent, secrets.paystackSigningSecrets);
    });

    describe.skipIf(!secretsOk)("Flutterwave", () => {
      for (const capture of flutterwave)
        defineFlutterwaveChecks(capture, secrets.flutterwaveSecretHashes);
    });

    describe("coverage: what Done-when needs to have been captured", () => {
      it("has every kind of capture T0b.6 asks for", () => {
        expect(
          missingCaptureKinds(loaded.captures),
          "T0b.6 is not done until these are captured",
        ).toEqual([]);
      });
    });
  });
}

/** What Done-when asks to have been captured and is not there yet. Empty means T0b.6's capture is complete. */
export function missingCaptureKinds(captures: readonly RealCapture[]): string[] {
  const paystackCurrent = captures.filter(
    (capture) =>
      capture.meta.provider === "paystack" &&
      headerOf(capture.meta, SIGNATURE_HEADER) !== undefined,
  );
  const rotation = paystackCurrent.filter((capture) => {
    const header = textHeader(capture.meta, SIGNATURE_HEADER);
    return header !== undefined && readHeaderShape(header).v1Count >= 2;
  });
  const flutterwaveV4 = captures.filter(
    (capture) =>
      capture.meta.provider === "flutterwave" &&
      headerOf(capture.meta, FLUTTERWAVE_V4_HEADER) !== undefined,
  );

  const missing: string[] = [];
  if (paystackCurrent.length === 0) missing.push("a Paystack delivery with Paystack-Signature");
  if (rotation.length === 0) {
    missing.push("a Paystack delivery signed during a rotation overlap (two v1 entries)");
  }
  if (groupResent(paystackCurrent).length === 0) {
    missing.push("the same Paystack event delivered twice (a resend)");
  }
  if (flutterwaveV4.length === 0) missing.push("a Flutterwave delivery with flutterwave-signature");
  return missing;
}

function definePaystackChecks(capture: RealCapture, signingSecrets: readonly string[]): void {
  const header = textHeader(capture.meta, SIGNATURE_HEADER);
  const base = {
    rawBody: capture.body,
    signatureHeader: header,
    legacySignatureHeader: undefined,
    signingSecrets,
    legacySecretKey: undefined,
  };
  const arrived = receivedSeconds(capture.meta);

  describe(capture.base, () => {
    it("is one Paystack-Signature header, not repeated", () => {
      expect(header, "the header").toBeTypeOf("string");
    });

    it("verifies with the production verifier at the moment it arrived (t. + raw body, 300 s window)", () => {
      const result = verifyPaystackSignature({ ...base, nowSeconds: arrived });
      expect(result).toMatchObject({ ok: true, scheme: "v1" });
      const shape = readHeaderShape(header ?? "");
      observe(
        `${capture.base}: t=${shape.t ?? "?"} arrived=${arrived} (t is ${arrived - (shape.t ?? arrived)} s before arrival), ` +
          `${shape.v1Count} v1 entr${shape.v1Count === 1 ? "y" : "ies"}, kid ${shape.kids.join("|")}, ` +
          `content-type ${textHeader(capture.meta, "content-type") ?? "(none)"}, ${capture.meta.bodyBytes} bytes, ` +
          `matched secret #${result.ok && result.scheme === "v1" ? result.secretIndex : "-"}`,
      );
      observe(`${capture.base}: headers ${Object.keys(capture.meta.headers).sort().join(", ")}`);
      observe(`${capture.base}: ${describeIdentifiers(capture.body, PAYSTACK_IDENTIFIERS)}`);
    });

    it("refuses it just outside the window, in both directions", () => {
      const t = readHeaderShape(header ?? "").t ?? arrived;
      for (const now of [
        t + SIGNATURE_TOLERANCE_SECONDS + 1,
        t - SIGNATURE_TOLERANCE_SECONDS - 1,
      ]) {
        expect(verifyPaystackSignature({ ...base, nowSeconds: now })).toEqual({
          ok: false,
          reason: "timestamp_out_of_tolerance",
        });
      }
      // The edge itself is inside.
      expect(
        verifyPaystackSignature({ ...base, nowSeconds: t + SIGNATURE_TOLERANCE_SECONDS }),
      ).toMatchObject({ ok: true });
    });

    it("refuses it with one byte of the body changed", () => {
      expect(
        verifyPaystackSignature({
          ...base,
          rawBody: flipOneByte(capture.body),
          nowSeconds: arrived,
        }),
      ).toEqual({ ok: false, reason: "no_match" });
    });

    it("refuses it once the body has been parsed and written out again", () => {
      const again = reserialise(capture.body);
      if (again === null) {
        observe(
          `${capture.base}: the body is already what JSON.stringify gives, so a re-serialised copy is identical and this control proves nothing here`,
        );
        return;
      }
      expect(verifyPaystackSignature({ ...base, rawBody: again, nowSeconds: arrived })).toEqual({
        ok: false,
        reason: "no_match",
      });
      observe(
        `${capture.base}: re-serialising changes ${capture.body.length} bytes into ${again.length}, and the signature no longer matches`,
      );
    });

    it("refuses it when t is changed inside the window: t is part of what is signed", () => {
      const shape = readHeaderShape(header ?? "");
      const edited = (header ?? "").replace(/(^|,)t=\d+/, `$1t=${(shape.t ?? arrived) + 1}`);
      expect(edited).not.toBe(header);
      expect(
        verifyPaystackSignature({ ...base, signatureHeader: edited, nowSeconds: arrived }),
      ).toEqual({ ok: false, reason: "no_match" });
    });

    it("refuses the wrong secret, and the right secret without its whsec_ prefix", () => {
      expect(
        verifyPaystackSignature({ ...base, signingSecrets: ["whsec_wrong"], nowSeconds: arrived }),
      ).toEqual({ ok: false, reason: "no_match" });

      const prefixed = signingSecrets.filter((secret) => secret.startsWith("whsec_"));
      if (prefixed.length === 0) {
        observe(
          `${capture.base}: no secret in the file starts with whsec_, so the prefix question is not answered`,
        );
        return;
      }
      const stripped = prefixed.map((secret) => secret.slice("whsec_".length));
      expect(
        verifyPaystackSignature({ ...base, signingSecrets: stripped, nowSeconds: arrived }),
      ).toEqual({ ok: false, reason: "no_match" });
      observe(`${capture.base}: the key is the WHOLE secret, whsec_ included`);
    });
  });
}

function defineRotationChecks(capture: RealCapture, signingSecrets: readonly string[]): void {
  const header = textHeader(capture.meta, SIGNATURE_HEADER);
  const arrived = receivedSeconds(capture.meta);
  const verifyWith = (secrets: readonly string[]) =>
    verifyPaystackSignature({
      rawBody: capture.body,
      signatureHeader: header,
      legacySignatureHeader: undefined,
      signingSecrets: secrets,
      legacySecretKey: undefined,
      nowSeconds: arrived,
    });

  describe(capture.base, () => {
    it("needs the secrets file to hold both secrets that were active", () => {
      expect(
        signingSecrets.length,
        "paystackSigningSecrets in secrets.json",
      ).toBeGreaterThanOrEqual(2);
    });

    it("verifies when both secrets are configured, and when either one alone is", () => {
      expect(verifyWith(signingSecrets)).toMatchObject({ ok: true });
      const alone = signingSecrets.map((secret) => verifyWith([secret]).ok);
      // At least two of the configured secrets each match one of the two signatures.
      expect(alone.filter(Boolean).length).toBeGreaterThanOrEqual(2);
      observe(
        `${capture.base}: ${alone.filter(Boolean).length} of ${signingSecrets.length} configured secrets verify it alone`,
      );
    });

    it("refuses it when neither secret is configured", () => {
      expect(verifyWith(["whsec_wrong"])).toEqual({ ok: false, reason: "no_match" });
    });
  });
}

function defineLegacyChecks(capture: RealCapture, legacySecretKey: string | undefined): void {
  const legacy = textHeader(capture.meta, LEGACY_SIGNATURE_HEADER);
  if (legacy === undefined) return;
  const arrived = receivedSeconds(capture.meta);

  describe(capture.base, () => {
    it("records that the deprecated header is sent alongside the current one", () => {
      observe(
        `${capture.base}: ${LEGACY_SIGNATURE_HEADER} is present (${legacy.length} characters), ` +
          `${headerOf(capture.meta, SIGNATURE_HEADER) === undefined ? "and Paystack-Signature is NOT" : "next to Paystack-Signature"}`,
      );
      expect(legacy.length).toBeGreaterThan(0);
    });

    it.skipIf(legacySecretKey === undefined)(
      "verifies with the secret key alone (SPIKE_3F_PAYSTACK_SECRET_KEY, from the environment, never committed)",
      () => {
        const result = verifyPaystackSignature({
          rawBody: capture.body,
          signatureHeader: undefined,
          legacySignatureHeader: legacy,
          signingSecrets: [],
          legacySecretKey,
          nowSeconds: arrived,
        });
        expect(result).toEqual({ ok: true, scheme: "legacy" });
      },
    );
  });
}

/** Captures of the same event: the same `event` and the same `data.id` (or `data.reference`). */
function groupResent(captures: readonly RealCapture[]): RealCapture[][] {
  const groups = new Map<string, RealCapture[]>();
  for (const capture of captures) {
    const json = parseJson(capture.body);
    const event = readPath(json, "event");
    const id = readPath(json, "data.id") ?? readPath(json, "data.reference");
    if (typeof event !== "string" || (typeof id !== "string" && typeof id !== "number")) continue;
    const key = `${event}|${String(id)}`;
    groups.set(key, [...(groups.get(key) ?? []), capture]);
  }
  return [...groups.values()].filter((group) => group.length >= 2);
}

function defineResendChecks(
  captures: readonly RealCapture[],
  signingSecrets: readonly string[],
): void {
  const groups = groupResent(captures);

  it("has an event that was delivered twice", () => {
    expect(groups.length, "two captures with the same event and data.id").toBeGreaterThan(0);
  });

  for (const group of groups) {
    const first = group[0];
    if (first === undefined) continue;
    const label = group.map((capture) => capture.base).join(" and ");

    it(`verifies every delivery of the same event: ${label}`, () => {
      for (const capture of group) {
        expect(
          verifyPaystackSignature({
            rawBody: capture.body,
            signatureHeader: textHeader(capture.meta, SIGNATURE_HEADER),
            legacySignatureHeader: undefined,
            signingSecrets,
            legacySecretKey: undefined,
            nowSeconds: receivedSeconds(capture.meta),
          }),
        ).toMatchObject({ ok: true });
      }
    });

    it(`records what a resend keeps and what it changes: ${label}`, () => {
      const headers = group.map((capture) => textHeader(capture.meta, SIGNATURE_HEADER) ?? "");
      const ts = headers.map((header) => readHeaderShape(header).t);
      const identical = group.every((capture) => capture.body.equals(first.body));
      observe(
        `resend of ${describeIdentifiers(first.body, ["event", "data.id", "data.reference"])}:`,
      );
      observe(`  bodies byte-identical: ${identical}`);
      observe(
        `  Paystack-Signature identical: ${new Set(headers).size === 1}; t values ${ts.join(", ")}`,
      );
      observe(
        `  SHA-256 of the raw body (the placeholder dedupe key) the same for all: ${new Set(group.map((capture) => capture.meta.bodySha256)).size === 1}`,
      );
      // The facts are recorded for RESULT.md and T8.2. What must hold is only that they are facts.
      expect(group.length).toBeGreaterThanOrEqual(2);
    });
  }
}

function defineFlutterwaveChecks(capture: RealCapture, secretHashes: readonly string[]): void {
  const v4 = textHeader(capture.meta, FLUTTERWAVE_V4_HEADER);
  const v3 = textHeader(capture.meta, FLUTTERWAVE_V3_HEADER);
  const signature = v4 ?? v3;

  describe(capture.base, () => {
    it("has one of the two signature headers", () => {
      expect(signature, `${FLUTTERWAVE_V4_HEADER} or ${FLUTTERWAVE_V3_HEADER}`).toBeTypeOf(
        "string",
      );
      observe(`${capture.base}: headers ${Object.keys(capture.meta.headers).sort().join(", ")}`);
      observe(
        `${capture.base}: ${capture.meta.bodyBytes} bytes, ${describeIdentifiers(capture.body, FLUTTERWAVE_IDENTIFIERS)}`,
      );
    });

    it("matches exactly one reading of the header (the v4 documentation conflict)", () => {
      expect(secretHashes.length, "flutterwaveSecretHashes in secrets.json").toBeGreaterThan(0);
      const probes = secretHashes.map((secret) =>
        probeFlutterwaveSignature(capture.body, signature ?? "", secret),
      );
      const matches = probes.flatMap((probe) => Object.entries(probe).filter(([, hit]) => hit));
      observe(
        `${capture.base}: header ${v4 !== undefined ? FLUTTERWAVE_V4_HEADER : FLUTTERWAVE_V3_HEADER} matches: ` +
          `${matches.map(([name]) => name).join(", ") || "NOTHING"}`,
      );
      expect(matches).toHaveLength(1);
    });

    it("is accepted by the verifier, which reads v4 as a Base64 HMAC and v3 as the static hash", () => {
      const result = verifyFlutterwaveSignature({
        rawBody: capture.body,
        v4Header: v4,
        v3Header: v3,
        secretHashes,
      });
      expect(result).toMatchObject({ ok: true });
    });

    it("says whether the signature covers the body", () => {
      const changed = verifyFlutterwaveSignature({
        rawBody: flipOneByte(capture.body),
        v4Header: v4,
        v3Header: v3,
        secretHashes,
      });
      if (v4 !== undefined) {
        // An HMAC covers the body: a changed byte is refused.
        expect(changed).toEqual({ ok: false, reason: "no_match" });
      } else {
        // A static hash signs nothing: the changed body is accepted. Recorded, and the reason the
        // event-age and replay checks in ARCHITECTURE.md 6 matter more for v3.
        expect(changed).toMatchObject({ ok: true });
        observe(
          `${capture.base}: ${FLUTTERWAVE_V3_HEADER} is static, so a changed body is accepted`,
        );
      }
    });

    it("records the age of the event against the time it arrived", () => {
      const stamp = readPath(parseJson(capture.body), "timestamp");
      const arrivedMs = Date.parse(capture.meta.receivedAt);
      if (typeof stamp === "number") {
        observe(
          `${capture.base}: body timestamp ${stamp} is ${arrivedMs - stamp} ms before arrival`,
        );
      } else if (typeof stamp === "string") {
        observe(
          `${capture.base}: body timestamp is a string: ${stamp} (arrived ${capture.meta.receivedAt})`,
        );
      } else {
        observe(`${capture.base}: the body has no top-level timestamp field`);
      }
      expect(Number.isFinite(arrivedMs)).toBe(true);
    });
  });
}
