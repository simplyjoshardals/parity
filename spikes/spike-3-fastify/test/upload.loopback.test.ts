// Spike 3E, scenario 7: "oversize uploads are rejected before being buffered fully".
//
// This is the ONE test in the spike that opens a port. inject() cannot answer this question, because
// light-my-request pushes the whole payload into the server whatever the server does (see
// upload.inject.test.ts). So this starts the app on 127.0.0.1 with an OS-chosen port, streams a body
// from a real client, and counts how much the client managed to send before the server answered.
// Nothing leaves the machine. Scenario 8's "no network" applies to every other test.
//
// Two outcomes both count as "stopped early", because the operating system decides which one the
// client sees. The server stops reading and closes the connection while unread bytes are still
// queued; TCP then sends a reset, and on some systems (seen on Windows) the reset reaches the client
// BEFORE it has read the 413, so the client gets ECONNRESET instead of a status. Either way the
// upload was cut short. The status code itself is proved by upload.inject.test.ts.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildContractApp } from "../src/contract-app.ts";
import { multipartContentType, TEST_LIMITS, VALID_ACCOUNT_ID } from "./contract-helpers.ts";

const BODY_FILE_BYTES = 128 * 1024 * 1024;
/** What the client may have sent when the response arrives: socket buffers plus a little parsing. */
const EARLY_ENOUGH = 16 * 1024 * 1024;

const app = buildContractApp({ uploadLimits: TEST_LIMITS });
let port = 0;
beforeAll(async () => {
  await app.listen({ host: "127.0.0.1", port: 0 });
  port = (app.server.address() as AddressInfo).port;
});
afterAll(async () => {
  await app.close();
});

type Outcome = {
  /** The status the client read, or 0 if the connection was reset before it could read one. */
  readonly status: number;
  readonly reset: boolean;
  /** Bytes the client had written when it saw the answer or the reset. */
  readonly sentAtStop: number;
};

function upload(options: {
  readonly filename: string;
  readonly mimetype: string;
  readonly declareLength: boolean;
  readonly fileBytes?: number;
}): Promise<Outcome> {
  const fileBytes = options.fileBytes ?? BODY_FILE_BYTES;
  const boundary = "----loopback";
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${options.filename}"\r\nContent-Type: ${options.mimetype}\r\n\r\n`;
  const tail = `\r\n--${boundary}\r\nContent-Disposition: form-data; name="accountId"\r\n\r\n${VALID_ACCOUNT_ID}\r\n--${boundary}--\r\n`;
  const headers: Record<string, string> = {
    "content-type": multipartContentType.replace("----spike3eboundary", boundary),
  };
  if (options.declareLength) {
    headers["content-length"] = String(head.length + fileBytes + tail.length);
  } else headers["transfer-encoding"] = "chunked";

  return new Promise((resolve, reject) => {
    // `agent: false`: one fresh connection per request, so no keep-alive socket outlives the test.
    const request = http.request({
      host: "127.0.0.1",
      port,
      method: "POST",
      path: "/api/v1/spike/uploads",
      headers,
      agent: false,
    });
    const chunk = Buffer.alloc(64 * 1024, 0x61);
    let sent = 0;
    let atResponse = -1;
    let status = 0;
    let settled = false;
    const finish = (outcome: Outcome | Error) => {
      if (settled) return;
      settled = true;
      request.destroy();
      if (outcome instanceof Error) reject(outcome);
      else resolve(outcome);
    };
    request.on("response", (response) => {
      status = response.statusCode ?? 0;
      atResponse = sent;
      response.resume();
      response.on("end", () => finish({ status, reset: false, sentAtStop: atResponse }));
    });
    request.on("error", (error: NodeJS.ErrnoException) => {
      if (atResponse >= 0) {
        // The server closes the connection after its answer, so a write error here is expected.
        finish({ status, reset: false, sentAtStop: atResponse });
      } else if (error.code === "ECONNRESET" || error.code === "EPIPE") {
        finish({ status: 0, reset: true, sentAtStop: sent });
      } else finish(error);
    });
    request.write(head);
    const pump = (): void => {
      while (sent < fileBytes && !settled) {
        // Never write past the declared size: the last chunk is whatever is left.
        const piece = fileBytes - sent < chunk.length ? chunk.subarray(0, fileBytes - sent) : chunk;
        sent += piece.length;
        if (!request.write(piece)) {
          request.once("drain", pump);
          return;
        }
      }
      if (!settled) request.end(tail);
    };
    pump();
  });
}

/** Rejected early: either the client read the expected status, or the connection was reset. */
function expectStoppedEarly(outcome: Outcome, status: number): void {
  if (!outcome.reset) expect(outcome.status).toBe(status);
  expect(outcome.sentAtStop).toBeLessThan(EARLY_ENOUGH);
}

// A reset must never hide a server that fell over: after every case, a normal upload still works.
afterEach(async () => {
  const outcome = await upload({
    filename: "ok.csv",
    mimetype: "text/csv",
    declareLength: true,
    fileBytes: 1024,
  });
  expect(outcome).toMatchObject({ status: 200, reset: false });
});

describe("an oversize or wrong-type upload stops being read early (real socket, 127.0.0.1)", () => {
  it.each([[true], [false]])(
    "answers 413, or resets, long before a 128 MiB file is sent (declared length: %s)",
    async (declareLength) => {
      const outcome = await upload({ filename: "big.csv", mimetype: "text/csv", declareLength });
      expectStoppedEarly(outcome, 413);
      expect(outcome.sentAtStop).toBeGreaterThanOrEqual(TEST_LIMITS.fileSizeBytes);
    },
  );

  it("answers 415, or resets, for a wrong file type without reading the file", async () => {
    const outcome = await upload({
      filename: "big.exe",
      mimetype: "application/x-msdownload",
      declareLength: false,
    });
    expectStoppedEarly(outcome, 415);
  });
});
