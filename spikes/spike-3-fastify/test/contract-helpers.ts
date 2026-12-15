// Test-only helpers for spike 3E: problem assertions, row fixtures and multipart bodies.
import { ProblemSchema, type Problem } from "@parity/contracts";
import type { LightMyRequestResponse } from "fastify";
import { Readable, Writable } from "node:stream";
import type { StoredRecord } from "../src/contract-plugin.ts";
import { DEFAULT_UPLOAD_LIMITS, type UploadLimits } from "../src/upload-plugin.ts";

/** Parses the body as a Problem (so a wrong shape fails here) and checks status and code. */
export function expectProblem(
  response: LightMyRequestResponse,
  status: number,
  code: string,
): Problem {
  const contentType = String(response.headers["content-type"]);
  if (!contentType.startsWith("application/problem+json")) {
    throw new Error(`expected application/problem+json, got ${contentType}: ${response.body}`);
  }
  const problem = ProblemSchema.parse(response.json());
  if (response.statusCode !== status || problem.status !== status || problem.code !== code) {
    throw new Error(
      `expected ${status} ${code}, got ${response.statusCode} ${problem.code} (${problem.status}): ${response.body}`,
    );
  }
  return problem;
}

/** Collects what the logger writes, one parsed object per line. */
export class LogCapture extends Writable {
  readonly lines: Record<string, unknown>[] = [];
  override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void) {
    for (const line of chunk.toString("utf8").split("\n")) {
      if (line.trim() === "") continue;
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed === "object" && parsed !== null) {
        this.lines.push(Object.fromEntries(Object.entries(parsed)));
      }
    }
    done();
  }
  text(): string {
    return JSON.stringify(this.lines);
  }
}

/** Small limits so the tests stay fast. The defaults are 25 MiB, and one test covers them. */
export const TEST_LIMITS: UploadLimits = { ...DEFAULT_UPLOAD_LIMITS, fileSizeBytes: 1024 * 1024 };

const ACCOUNT_ID = "22222222-2222-4222-8222-222222222222";
export const VALID_ACCOUNT_ID = ACCOUNT_ID;

export function storedRecord(n: number): StoredRecord {
  return {
    id: `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`,
    kind: "provider_payment",
    accountId: ACCOUNT_ID,
    accountName: "Paystack NGN",
    reference: `ref-${n}`,
    externalId: `ext-${n}`,
    amount: { minor: "970000", currency: "NGN" },
    net: { minor: "965000", currency: "NGN" },
    occurredAt: "2026-11-03T13:20:00Z",
    valueDate: null,
    voided: false,
    rawPayload: "never leave the server",
  };
}

// ---- multipart bodies, built by hand so the tests need no form-data library -------------------

const BOUNDARY = "----spike3eboundary";
export const multipartContentType = `multipart/form-data; boundary=${BOUNDARY}`;

export type FormPart =
  | { readonly kind: "field"; readonly name: string; readonly value: string }
  | {
      readonly kind: "file";
      readonly name: string;
      readonly filename: string;
      readonly mimetype: string;
      readonly content: Buffer;
    };

export const field = (name: string, value: string): FormPart => ({ kind: "field", name, value });
export const csvFile = (
  content: Buffer | string,
  filename = "bank.csv",
  name = "file",
): FormPart => ({
  kind: "file",
  name,
  filename,
  mimetype: "text/csv",
  content: Buffer.from(content),
});
export const jsonFile = (content: string, filename = "bank.json"): FormPart => ({
  kind: "file",
  name: "file",
  filename,
  mimetype: "application/json",
  content: Buffer.from(content),
});

function partHeader(part: FormPart): string {
  return part.kind === "field"
    ? `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${part.name}"\r\n\r\n`
    : `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\nContent-Type: ${part.mimetype}\r\n\r\n`;
}

export function multipartBody(parts: readonly FormPart[], { close = true } = {}): Buffer {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    chunks.push(Buffer.from(partHeader(part)));
    chunks.push(part.kind === "field" ? Buffer.from(part.value) : part.content);
    chunks.push(Buffer.from("\r\n"));
  }
  if (close) chunks.push(Buffer.from(`--${BOUNDARY}--\r\n`));
  return Buffer.concat(chunks);
}

export type StreamedUpload = {
  readonly payload: Readable;
  readonly headers: Record<string, string>;
  readonly totalBytes: number;
  /** How many bytes the server has pulled out of the stream so far. */
  pulledBytes(): number;
};

/**
 * A multipart body that is produced on demand, 64 KiB at a time, and never exists in memory as a
 * whole. `pulledBytes()` shows how much of it the server actually asked for, which is how the tests
 * tell "rejected early" from "read everything, then rejected".
 */
export function streamedUpload(options: {
  readonly fileBytes: number;
  readonly filename?: string;
  readonly mimetype?: string;
  readonly declareLength: boolean;
}): StreamedUpload {
  const CHUNK = 64 * 1024;
  const head = Buffer.from(
    partHeader({
      kind: "file",
      name: "file",
      filename: options.filename ?? "bank.csv",
      mimetype: options.mimetype ?? "text/csv",
      content: Buffer.alloc(0),
    }),
  );
  const tail = Buffer.from(
    `\r\n${partHeader({ kind: "field", name: "accountId", value: "" })}${ACCOUNT_ID}\r\n--${BOUNDARY}--\r\n`,
  );
  const totalBytes = head.length + options.fileBytes + tail.length;
  let pulled = 0;
  async function* source(): AsyncGenerator<Buffer> {
    pulled += head.length;
    yield head;
    let left = options.fileBytes;
    while (left > 0) {
      const size = Math.min(CHUNK, left);
      left -= size;
      pulled += size;
      yield Buffer.alloc(size, 0x61); // the letter "a"
    }
    pulled += tail.length;
    yield tail;
  }
  return {
    payload: Readable.from(source()),
    headers: {
      "content-type": multipartContentType,
      ...(options.declareLength ? { "content-length": String(totalBytes) } : {}),
    },
    totalBytes,
    pulledBytes: () => pulled,
  };
}
