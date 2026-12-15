// Spike 3E, scenario 7 (and 8): upload limits, through inject() only. No port is opened.
//
// What inject() CANNOT show is that the server stops READING an oversize body early: light-my-request
// pushes the whole payload whatever the server does. That claim is proved by upload.loopback.test.ts.
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildContractApp } from "../src/contract-app.ts";
import { DEFAULT_UPLOAD_LIMITS } from "../src/upload-plugin.ts";
import {
  csvFile,
  expectProblem,
  field,
  jsonFile,
  LogCapture,
  multipartBody,
  multipartContentType,
  streamedUpload,
  TEST_LIMITS,
  VALID_ACCOUNT_ID,
  type FormPart,
} from "./contract-helpers.ts";

const apps: FastifyInstance[] = [];
function build(options: Parameters<typeof buildContractApp>[0] = {}): FastifyInstance {
  const app = buildContractApp({ uploadLimits: TEST_LIMITS, ...options });
  apps.push(app);
  return app;
}
afterEach(async () => {
  for (const app of apps.splice(0)) {
    expect(app.server.listening, "the spike must never open a port").toBe(false);
    await app.close();
  }
});

const UPLOADS = "/api/v1/spike/uploads";
const LIMIT = TEST_LIMITS.fileSizeBytes;
const account = field("accountId", VALID_ACCOUNT_ID);

function post(app: FastifyInstance, parts: readonly FormPart[], options?: { close?: boolean }) {
  return app.inject({
    method: "POST",
    url: UPLOADS,
    payload: multipartBody(parts, options),
    headers: { "content-type": multipartContentType },
  });
}

describe("a valid upload", () => {
  it("returns the byte count and the SHA-256 of what was sent", async () => {
    const content = "date,amount\n2026-11-03,970000\n";
    const response = await post(build(), [csvFile(content), account]);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      accountId: VALID_ACCOUNT_ID,
      filename: "bank.csv",
      bytes: Buffer.byteLength(content),
      sha256: createHash("sha256").update(content).digest("hex"),
    });
  });

  it("accepts the file when the text field comes first", async () => {
    const response = await post(build(), [account, csvFile("a\n")]);
    expect(response.statusCode).toBe(200);
  });
});

describe("file size", () => {
  it("accepts a file of exactly the limit", async () => {
    const response = await post(build(), [csvFile(Buffer.alloc(LIMIT, 0x61)), account]);
    expect(response.statusCode).toBe(200);
    expect(response.json<{ bytes: number }>().bytes).toBe(LIMIT);
  });

  it("rejects a file one byte over the limit with FILE_TOO_LARGE", async () => {
    const response = await post(build(), [csvFile(Buffer.alloc(LIMIT + 1, 0x61)), account]);
    expectProblem(response, 413, "FILE_TOO_LARGE");
  });

  it("rejects a huge file given as a stream, with and without a declared length", async () => {
    for (const declareLength of [false, true]) {
      const upload = streamedUpload({ fileBytes: 32 * 1024 * 1024, declareLength });
      const response = await build().inject({
        method: "POST",
        url: UPLOADS,
        payload: upload.payload,
        headers: upload.headers,
      });
      expectProblem(response, 413, "FILE_TOO_LARGE");
      // The client is told to stop sending (see the loopback test for what that achieves).
      expect(response.headers["connection"]).toBe("close");
    }
  });

  it("honours a different limit when one is configured", async () => {
    const app = build({ uploadLimits: { ...TEST_LIMITS, fileSizeBytes: 10 } });
    expect((await post(app, [csvFile("0123456789"), account])).statusCode).toBe(200);
    expectProblem(await post(app, [csvFile("0123456789A"), account]), 413, "FILE_TOO_LARGE");
  });

  it("still serves the next upload after a rejected one", async () => {
    const app = build();
    expectProblem(
      await post(app, [csvFile(Buffer.alloc(LIMIT + 1)), account]),
      413,
      "FILE_TOO_LARGE",
    );
    expect((await post(app, [csvFile("a\n"), account])).statusCode).toBe(200);
  });
});

describe("the default limits", () => {
  it("recommends 25 MiB, and a 2 MiB file passes although it is bigger than Fastify's 1 MiB bodyLimit", async () => {
    expect(DEFAULT_UPLOAD_LIMITS.fileSizeBytes).toBe(25 * 1024 * 1024);
    // No `uploadLimits` given, so the plugin's own defaults apply.
    const app = buildContractApp();
    apps.push(app);
    const response = await app.inject({
      method: "POST",
      url: UPLOADS,
      payload: multipartBody([csvFile(Buffer.alloc(2 * 1024 * 1024, 0x61)), account]),
      headers: { "content-type": multipartContentType },
    });
    expect(response.statusCode).toBe(200);
  });
});

describe("file count and field limits", () => {
  it("rejects a second file with TOO_MANY_FILES at path file", async () => {
    const response = await post(build(), [
      csvFile("a\n"),
      csvFile("b\n", "other.csv", "file"),
      account,
    ]);
    const problem = expectProblem(response, 422, "VALIDATION_FAILED");
    expect(problem.errors).toEqual([
      { path: "file", code: "TOO_MANY_FILES", message: expect.any(String) as string },
    ]);
  });

  it("rejects too many text fields with TOO_MANY_FIELDS", async () => {
    const many = Array.from({ length: DEFAULT_UPLOAD_LIMITS.fields + 1 }, (_, i) =>
      field(`f${i}`, "x"),
    );
    const response = await post(build(), [csvFile("a\n"), ...many]);
    const problem = expectProblem(response, 422, "VALIDATION_FAILED");
    expect(problem.errors?.[0]?.code).toBe("TOO_MANY_FIELDS");
  });

  it("rejects a text field longer than its limit with FIELD_TOO_LONG", async () => {
    const response = await post(build(), [
      csvFile("a\n"),
      field("accountId", "x".repeat(DEFAULT_UPLOAD_LIMITS.fieldSizeBytes + 1)),
    ]);
    const problem = expectProblem(response, 422, "VALIDATION_FAILED");
    expect(problem.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "accountId", code: "FIELD_TOO_LONG" }),
      ]),
    );
  });

  it("rejects the same field sent twice with DUPLICATE_FIELD", async () => {
    const response = await post(build(), [csvFile("a\n"), account, account]);
    const problem = expectProblem(response, 422, "VALIDATION_FAILED");
    expect(problem.errors).toEqual([
      { path: "accountId", code: "DUPLICATE_FIELD", message: expect.any(String) as string },
    ]);
  });
});

describe("what the form must contain", () => {
  it("names the missing file and the missing field together", async () => {
    const problem = expectProblem(await post(build(), []), 422, "VALIDATION_FAILED");
    expect(problem.errors?.map((e) => e.path).sort()).toEqual(["accountId", "file"]);
    expect(problem.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "file", code: "REQUIRED" }),
        expect.objectContaining({ path: "accountId", code: "REQUIRED" }),
      ]),
    );
  });

  it("rejects an accountId that is not an id", async () => {
    const response = await post(build(), [csvFile("a\n"), field("accountId", "not-an-id")]);
    const problem = expectProblem(response, 422, "VALIDATION_FAILED");
    expect(problem.errors?.map((e) => e.path)).toEqual(["accountId"]);
    // Present but wrong is not "required".
    expect(problem.errors?.[0]?.code).not.toBe("REQUIRED");
  });

  it("rejects an unknown text field by name", async () => {
    const response = await post(build(), [csvFile("a\n"), account, field("role", "admin")]);
    const problem = expectProblem(response, 422, "VALIDATION_FAILED");
    expect(problem.errors).toEqual([
      { path: "role", code: "UNKNOWN_PARAMETER", message: expect.any(String) as string },
    ]);
  });

  it("rejects a file sent under the wrong field name", async () => {
    const response = await post(build(), [csvFile("a\n", "bank.csv", "attachment"), account]);
    const problem = expectProblem(response, 422, "VALIDATION_FAILED");
    expect(problem.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "attachment", code: "UNKNOWN_PARAMETER" }),
      ]),
    );
  });
});

describe("file type", () => {
  it.each([
    ["a wrong extension", "bank.exe", "text/csv"],
    ["a wrong MIME type", "bank.csv", "application/zip"],
    ["no extension", "bank", "text/csv"],
  ])("refuses %s with UNSUPPORTED_FILE_TYPE", async (_label, filename, mimetype) => {
    const part: FormPart = {
      kind: "file",
      name: "file",
      filename,
      mimetype,
      content: Buffer.from("a\n"),
    };
    expectProblem(await post(build(), [part, account]), 415, "UNSUPPORTED_FILE_TYPE");
  });

  it("accepts a JSON file, because an import is CSV or JSON", async () => {
    const response = await post(build(), [jsonFile('{"rows":[]}'), account]);
    expect(response.statusCode).toBe(200);
    expect(response.json<{ filename: string }>().filename).toBe("bank.json");
  });

  it("refuses a .csv name that claims to be JSON, and the other way round", async () => {
    const wrong: FormPart[] = [
      {
        kind: "file",
        name: "file",
        filename: "a.csv",
        mimetype: "application/json",
        content: Buffer.from("x"),
      },
      {
        kind: "file",
        name: "file",
        filename: "a.json",
        mimetype: "text/csv",
        content: Buffer.from("x"),
      },
    ];
    for (const part of wrong) {
      expectProblem(await post(build(), [part, account]), 415, "UNSUPPORTED_FILE_TYPE");
    }
  });

  it("accepts an upper-case extension", async () => {
    expect((await post(build(), [csvFile("a\n", "BANK.CSV"), account])).statusCode).toBe(200);
  });

  it("refuses a JSON request to the upload route", async () => {
    const response = await build().inject({ method: "POST", url: UPLOADS, payload: { a: 1 } });
    expectProblem(response, 415, "UNSUPPORTED_FILE_TYPE");
  });
});

describe("a broken upload", () => {
  it("answers a body that ends early with a 4xx problem, not a 500", async () => {
    const log = new LogCapture();
    const response = await post(build({ logStream: log }), [csvFile("a,b\n"), account], {
      close: false,
    });
    expectProblem(response, 422, "VALIDATION_FAILED");
    // The parser's own message is logged for the team and never sent to the client.
    expect(log.text()).toContain("the upload body could not be parsed");
    expect(response.body).not.toContain("multipart");
  });

  it("answers a body cut in the middle of a header the same way", async () => {
    const whole = multipartBody([csvFile("a,b\n"), account]);
    const response = await build().inject({
      method: "POST",
      url: UPLOADS,
      payload: whole.subarray(0, 90),
      headers: { "content-type": multipartContentType },
    });
    expectProblem(response, 422, "VALIDATION_FAILED");
  });
});
