import { timingSafeEqual } from "node:crypto";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import {
  BODY_EXTENSION,
  buildCaptureMeta,
  CAPTURE_PROVIDERS,
  captureBaseName,
  META_EXTENSION,
  type CaptureProvider,
} from "./capture-record.js";

// Spike 3F (T0b.6, scenario 10): the endpoint a provider's test webhooks are sent to, through a tunnel.
// It is `node:http` and nothing else on purpose. A framework would parse the body, and this file exists to
// keep the bytes the provider signed: the request body is collected as Buffers, written as they are,
// and never decoded.
//
// It is reachable from the internet while a tunnel is up, and it writes files, so:
//   - the path carries a secret token: POST /capture/<provider>/<token>. Without it, 404 (not 401: a
//     scanner learns nothing). The token is compared in constant time.
//   - the body is capped, and the number of files is capped, so a stranger who finds the URL fills
//     neither the disk nor the memory.
//   - file names come from the provider, the time and a counter. Nothing the caller sends names a file.
//   - it listens on 127.0.0.1 only. The tunnel client runs on this machine and connects to it.
//   - it answers 200 to anything it stored (a provider retries on anything else), and logs header NAMES
//     and sizes only: never a body, a signature or a secret.

export const DEFAULT_CAPTURE_PORT = 4300;
export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
export const DEFAULT_MAX_FILES = 200;
export const TOKEN_MIN_LENGTH = 16;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;
const CAPTURE_HOST = "127.0.0.1";

export type CaptureServerOptions = {
  /** Where the `.body` and `.meta` files go. Created if missing. */
  readonly dir: string;
  /** Required. Part of every accepted path. */
  readonly token: string;
  /** 0 picks a free port, which is what the tests use. */
  readonly port: number;
  readonly maxBodyBytes?: number;
  /** Stops capturing after this many captures in `dir`, counting those already there. */
  readonly maxFiles?: number;
  /** For tests. */
  readonly now?: () => Date;
  /** One line per event. Default: console.info. */
  readonly log?: (line: string) => void;
};

function isCaptureProvider(value: string): value is CaptureProvider {
  return (CAPTURE_PROVIDERS as readonly string[]).includes(value);
}

function sameToken(candidate: string, token: string): boolean {
  const a = Buffer.from(candidate, "utf8");
  const b = Buffer.from(token, "utf8");
  // timingSafeEqual needs equal lengths. A different length is already a mismatch; the token's length
  // is not a secret worth a constant-time branch.
  return a.length === b.length && timingSafeEqual(a, b);
}

type Route =
  { readonly kind: "capture"; readonly provider: CaptureProvider } | { readonly kind: "not_found" };

/** `/capture/<provider>/<token>` and nothing else. A query string is ignored. */
function route(url: string | undefined, token: string): Route {
  const path = (url ?? "").split("?")[0] ?? "";
  const parts = path.split("/");
  // ["", "capture", provider, token]
  if (parts.length !== 4 || parts[0] !== "" || parts[1] !== "capture") return { kind: "not_found" };
  const [, , provider = "", candidate = ""] = parts;
  if (!isCaptureProvider(provider) || !sameToken(candidate, token)) return { kind: "not_found" };
  return { kind: "capture", provider };
}

function reply(response: ServerResponse, status: number, code?: string, close = false): void {
  const body = code === undefined ? "{}" : JSON.stringify({ code });
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    ...(close && { connection: "close" }),
  });
  response.end(body);
}

type BodyResult =
  | { readonly ok: true; readonly body: Buffer }
  | { readonly ok: false; readonly reason: "too_large" | "aborted" };

function readBody(request: IncomingMessage, limit: number): Promise<BodyResult> {
  return new Promise((resolve) => {
    const declared = Number(request.headers["content-length"]);
    if (Number.isFinite(declared) && declared > limit) {
      resolve({ ok: false, reason: "too_large" });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        chunks.length = 0;
        resolve({ ok: false, reason: "too_large" });
        request.removeAllListeners("data");
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve({ ok: true, body: Buffer.concat(chunks) }));
    request.on("error", () => resolve({ ok: false, reason: "aborted" }));
    request.on("aborted", () => resolve({ ok: false, reason: "aborted" }));
  });
}

function countCaptures(dir: string): number {
  return readdirSync(dir).filter((name) => name.endsWith(META_EXTENSION)).length;
}

export function createCaptureServer(options: CaptureServerOptions): Server {
  if (options.token.length < TOKEN_MIN_LENGTH || !TOKEN_PATTERN.test(options.token)) {
    throw new Error(`The capture token needs ${TOKEN_MIN_LENGTH}+ letters, digits, - or _.`);
  }
  const limit = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((line: string) => console.info(line));
  mkdirSync(options.dir, { recursive: true });
  let stored = countCaptures(options.dir);
  let sequence = stored;

  return createServer((request, response) => {
    const target = route(request.url, options.token);
    if (target.kind === "not_found") {
      request.resume();
      reply(response, 404, "NOT_FOUND");
      return;
    }
    if (request.method !== "POST") {
      request.resume();
      reply(response, 405, "METHOD_NOT_ALLOWED");
      return;
    }
    if (stored >= maxFiles) {
      request.resume();
      log(`capture refused: ${maxFiles} captures are already stored`);
      reply(response, 503, "CAPTURE_FULL", true);
      return;
    }

    void readBody(request, limit).then((result) => {
      if (!result.ok) {
        log(`capture refused: ${result.reason}`);
        if (result.reason === "too_large") reply(response, 413, "BODY_TOO_LARGE", true);
        else response.destroy();
        return;
      }
      const receivedAt = now();
      sequence += 1;
      const base = captureBaseName(target.provider, receivedAt, sequence);
      const meta = buildCaptureMeta({
        provider: target.provider,
        receivedAt,
        method: request.method ?? "POST",
        path: `/capture/${target.provider}`,
        headers: request.headers,
        body: result.body,
      });
      try {
        // Body first, then meta: a `.meta` file means the `.body` next to it is complete. `wx` refuses
        // to overwrite, so a counter mistake cannot destroy an earlier capture.
        writeFileSync(join(options.dir, `${base}${BODY_EXTENSION}`), result.body, { flag: "wx" });
        writeFileSync(
          join(options.dir, `${base}${META_EXTENSION}`),
          `${JSON.stringify(meta, null, 2)}\n`,
          { flag: "wx" },
        );
      } catch {
        log(`capture failed to write ${base}`);
        reply(response, 500, "CAPTURE_WRITE_FAILED");
        return;
      }
      stored += 1;
      const names = Object.keys(meta.headers).filter((name) => /sig|hash|webhook/i.test(name));
      log(
        `captured ${base}: ${meta.bodyBytes} bytes, signature headers present: ${names.join(", ") || "none"}`,
      );
      reply(response, 200);
    });
  });
}

export type CaptureEnvError =
  | { readonly kind: "missing_token" }
  | { readonly kind: "bad_token" }
  | { readonly kind: "bad_port" };

export type CaptureEnvResult =
  | { readonly ok: true; readonly token: string; readonly port: number; readonly host: string }
  | { readonly ok: false; readonly errors: readonly CaptureEnvError[] };

/** The tunnel client connects from this machine, so the endpoint never listens on anything wider. */
export function parseCaptureEnv(
  env: Readonly<Record<string, string | undefined>>,
): CaptureEnvResult {
  const errors: CaptureEnvError[] = [];
  const token = env["SPIKE_3F_CAPTURE_TOKEN"]?.trim() ?? "";
  if (token === "") errors.push({ kind: "missing_token" });
  else if (token.length < TOKEN_MIN_LENGTH || !TOKEN_PATTERN.test(token)) {
    errors.push({ kind: "bad_token" });
  }

  const portText = env["SPIKE_3F_CAPTURE_PORT"]?.trim() ?? "";
  let port = DEFAULT_CAPTURE_PORT;
  if (portText !== "") {
    port = /^\d{1,5}$/.test(portText) ? Number(portText) : Number.NaN;
    if (!Number.isInteger(port) || port < 1 || port > 65_535) errors.push({ kind: "bad_port" });
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, token, port, host: CAPTURE_HOST };
}

export function describeCaptureEnvError(error: CaptureEnvError): string {
  switch (error.kind) {
    case "missing_token":
      return `SPIKE_3F_CAPTURE_TOKEN is required. Make one: node -e "console.log(require('node:crypto').randomBytes(18).toString('base64url'))"`;
    case "bad_token":
      return `SPIKE_3F_CAPTURE_TOKEN must be ${TOKEN_MIN_LENGTH}+ characters from A-Z, a-z, 0-9, - and _.`;
    case "bad_port":
      return "SPIKE_3F_CAPTURE_PORT must be a whole number from 1 to 65535.";
  }
}
