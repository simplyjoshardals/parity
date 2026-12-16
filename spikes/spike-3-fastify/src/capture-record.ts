import { createHash } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { z } from "zod";

// Spike 3F (T0b.6, scenario 10): what a captured webhook looks like on disk. Pure: nothing here touches
// the file system or the network, so the tests control every input.
//
// A capture is two files with the same base name:
//   <base>.body   the request body, byte for byte, exactly as it arrived. Nothing parsed it.
//   <base>.meta   JSON: the provider, when it arrived, the headers, and the body's size and SHA-256.
// The SHA-256 is how a later run notices that something changed the bytes (git converting line endings
// is the usual culprit on Windows): the signature would then fail for a reason that has nothing to do
// with the signature scheme.

export const CAPTURE_PROVIDERS = ["paystack", "flutterwave"] as const;
export type CaptureProvider = (typeof CAPTURE_PROVIDERS)[number];

export const CAPTURE_META_VERSION = 1;

/**
 * Headers a capture never keeps. A tunnel or a proxy may add them and they are credentials, so they have
 * no business in a file that is committed. Everything else is kept as it arrived, in Node's lower case.
 */
const DROPPED_HEADERS: ReadonlySet<string> = new Set([
  "cookie",
  "set-cookie",
  "authorization",
  "proxy-authorization",
]);

const HeaderValueSchema = z.union([z.string(), z.array(z.string())]);

export const CaptureMetaSchema = z
  .object({
    version: z.literal(CAPTURE_META_VERSION),
    provider: z.enum(CAPTURE_PROVIDERS),
    /** When the capture endpoint received it: ISO 8601, UTC. The only clock in a capture. */
    receivedAt: z.iso.datetime(),
    method: z.string().min(1),
    /** The path as requested, WITHOUT the capture token (see `redactCapturePath`). */
    path: z.string().startsWith("/"),
    headers: z.record(z.string(), HeaderValueSchema),
    bodyBytes: z.number().int().nonnegative(),
    bodySha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

export type CaptureMeta = z.infer<typeof CaptureMetaSchema>;

export const sha256Hex = (bytes: Buffer): string =>
  createHash("sha256").update(bytes).digest("hex");

export type BuildCaptureInput = {
  readonly provider: CaptureProvider;
  readonly receivedAt: Date;
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
};

export function buildCaptureMeta(input: BuildCaptureInput): CaptureMeta {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(input.headers)) {
    if (value === undefined || DROPPED_HEADERS.has(name)) continue;
    headers[name] = Array.isArray(value) ? [...value] : value;
  }
  return {
    version: CAPTURE_META_VERSION,
    provider: input.provider,
    receivedAt: input.receivedAt.toISOString(),
    method: input.method,
    path: input.path,
    headers,
    bodyBytes: input.body.length,
    bodySha256: sha256Hex(input.body),
  };
}

export type ParsedMeta =
  | { readonly ok: true; readonly meta: CaptureMeta }
  | { readonly ok: false; readonly reason: string };

/** Reads the text of a `.meta` file. The reason names the field, never the content. */
export function parseCaptureMeta(text: string): ParsedMeta {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not valid JSON" };
  }
  const parsed = CaptureMetaSchema.safeParse(json);
  if (parsed.success) return { ok: true, meta: parsed.data };
  const first = parsed.error.issues[0];
  const where = first === undefined || first.path.length === 0 ? "the file" : first.path.join(".");
  return { ok: false, reason: `invalid at ${where}` };
}

export type BodyCheck =
  { readonly ok: true } | { readonly ok: false; readonly reason: "size_differs" | "hash_differs" };

/** True only if these are the bytes that were captured. */
export function checkBody(meta: CaptureMeta, body: Buffer): BodyCheck {
  if (body.length !== meta.bodyBytes) return { ok: false, reason: "size_differs" };
  if (sha256Hex(body) !== meta.bodySha256) return { ok: false, reason: "hash_differs" };
  return { ok: true };
}

/**
 * The base name of a capture's two files. Built from the provider, the time and a sequence number only,
 * never from anything the caller sent, so a caller cannot choose a path.
 */
export function captureBaseName(
  provider: CaptureProvider,
  receivedAt: Date,
  sequence: number,
): string {
  const stamp = receivedAt.toISOString().replace(/[-:.]/g, "");
  return `${provider}-${stamp}-${String(sequence).padStart(3, "0")}`;
}

export const BODY_EXTENSION = ".body";
export const META_EXTENSION = ".meta";
