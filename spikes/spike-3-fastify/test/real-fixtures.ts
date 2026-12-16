// Spike 3F (T0b.6) test helper: reads captured webhooks and the signing secrets from disk, and reports
// problems as data. A problem is something wrong with the files, not with the signature scheme: a
// missing `.body`, a `.meta` that does not parse, or a body whose bytes are no longer the captured ones.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  BODY_EXTENSION,
  checkBody,
  META_EXTENSION,
  parseCaptureMeta,
  type CaptureMeta,
} from "../src/capture-record.js";

export type RealCapture = {
  /** The file name without its extension, for example `paystack-20261216T091500123Z-001`. */
  readonly base: string;
  readonly meta: CaptureMeta;
  readonly body: Buffer;
};

export type LoadedCaptures = {
  readonly captures: readonly RealCapture[];
  /** One line per broken capture. Empty when everything on disk is intact. */
  readonly problems: readonly string[];
};

export function loadCaptures(dir: string): LoadedCaptures {
  if (!existsSync(dir)) return { captures: [], problems: [] };
  const names = readdirSync(dir).sort();
  const captures: RealCapture[] = [];
  const problems: string[] = [];

  for (const name of names) {
    const isMeta = name.endsWith(META_EXTENSION);
    const isBody = name.endsWith(BODY_EXTENSION);
    if (!isMeta && !isBody) continue;
    const base = name.slice(0, name.length - (isMeta ? META_EXTENSION : BODY_EXTENSION).length);

    if (isBody) {
      if (!names.includes(`${base}${META_EXTENSION}`))
        problems.push(`${base}: a body with no .meta`);
      continue;
    }
    const parsed = parseCaptureMeta(readFileSync(join(dir, name), "utf8"));
    if (!parsed.ok) {
      problems.push(`${base}: .meta is ${parsed.reason}`);
      continue;
    }
    const bodyPath = join(dir, `${base}${BODY_EXTENSION}`);
    if (!existsSync(bodyPath)) {
      problems.push(`${base}: a .meta with no .body`);
      continue;
    }
    const body = readFileSync(bodyPath);
    const check = checkBody(parsed.meta, body);
    if (!check.ok) {
      problems.push(
        `${base}: the body is not the captured bytes (${check.reason}). Check .gitattributes: ` +
          `a checkout that converts line endings breaks every signature.`,
      );
      continue;
    }
    captures.push({ base, meta: parsed.meta, body });
  }
  return { captures, problems };
}

const SecretsSchema = z
  .object({
    paystackSigningSecrets: z
      .array(
        z
          .string()
          .min(1)
          .refine((value) => !value.startsWith("sk_"), {
            message: "an API secret key (sk_...) must never be committed",
          }),
      )
      .default([]),
    flutterwaveSecretHashes: z.array(z.string().min(1)).default([]),
  })
  .strict();

export type FixtureSecrets = z.infer<typeof SecretsSchema>;

export type SecretsResult =
  | { readonly ok: true; readonly secrets: FixtureSecrets }
  | { readonly ok: false; readonly reason: string };

/** The reason names the problem and never echoes a value. */
export function loadSecrets(file: string): SecretsResult {
  if (!existsSync(file)) return { ok: false, reason: "the secrets file does not exist" };
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { ok: false, reason: "the secrets file is not valid JSON" };
  }
  const parsed = SecretsSchema.safeParse(json);
  if (parsed.success) return { ok: true, secrets: parsed.data };
  const issue = parsed.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "the file" : issue.path.join(".");
  return { ok: false, reason: `the secrets file is invalid at ${where}: ${issue?.message ?? ""}` };
}
