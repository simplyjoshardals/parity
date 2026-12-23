import { MoneySchema, ProblemSchema } from "@parity/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp, type App } from "../src/app.js";
import { mapError } from "../src/plugins/errors.js";
import { captureLogs } from "./helpers.js";

// No real route takes a body yet, so these add test-only routes to the real app. That proves what
// every route from S1 on inherits from buildApp(): the Zod compilers and the error mapping.

let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function amountsApp(): App {
  app = buildApp({ logger: false });
  app.post(
    "/amounts",
    // A response object schema strips unknown keys, so a request that reuses it is made strict.
    { schema: { body: MoneySchema.strict(), response: { 200: MoneySchema } } },
    async (request) => request.body,
  );
  return app;
}

const post = (api: App, payload: object) =>
  api.inject({ method: "POST", url: "/amounts", payload });

const fieldsOf = (body: unknown) =>
  ProblemSchema.parse(body).errors?.map(({ path, code }) => [path, code]);

describe("a request body with a Zod schema", () => {
  it("is accepted when minor is a string of digits", async () => {
    const response = await post(amountsApp(), { minor: "970000", currency: "NGN" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ minor: "970000", currency: "NGN" });
  });

  it.each([
    ["a float number", 9700.5, "INVALID_TYPE"],
    ["a whole number (no coercion)", 970000, "INVALID_TYPE"],
    ["a decimal string", "9700.50", "INVALID_FORMAT"],
  ])("refuses minor as %s, naming the field", async (_label, minor, code) => {
    const response = await post(amountsApp(), { minor, currency: "NGN" });

    expect(response.statusCode).toBe(422);
    expect(fieldsOf(response.json())).toEqual([["minor", code]]);
  });

  it("reports every failing field, with REQUIRED and UNKNOWN_PARAMETER", async () => {
    const response = await post(amountsApp(), { minor: 1.5, note: "x" });

    expect(fieldsOf(response.json())).toEqual([
      ["minor", "INVALID_TYPE"],
      ["currency", "REQUIRED"],
      ["note", "UNKNOWN_PARAMETER"],
    ]);
  });

  it("names the body when the whole of it is the wrong kind", async () => {
    const response = await amountsApp().inject({
      method: "POST",
      url: "/amounts",
      headers: { "content-type": "text/plain" },
      payload: "970000",
    });

    expect(response.statusCode).toBe(422);
    expect(fieldsOf(response.json())).toEqual([["body", "INVALID_TYPE"]]);
  });
});

describe("a response schema", () => {
  it("strips a field the handler returns but the schema does not list", async () => {
    app = buildApp({ logger: false });
    app.get("/leak", { schema: { response: { 200: MoneySchema } } }, async () => ({
      minor: "1",
      currency: "NGN",
      ledgerNote: "internal only",
    }));

    const response = await app.inject({ method: "GET", url: "/leak" });

    expect(response.json()).toEqual({ minor: "1", currency: "NGN" });
  });
});

describe("upload limit errors (no upload route yet)", () => {
  it.each([
    ["FST_REQ_FILE_TOO_LARGE", 413, "FILE_TOO_LARGE", undefined],
    ["FST_FILES_LIMIT", 422, "VALIDATION_FAILED", ["file", "TOO_MANY_FILES"]],
    ["FST_FIELDS_LIMIT", 422, "VALIDATION_FAILED", ["body", "TOO_MANY_FIELDS"]],
    ["FST_PARTS_LIMIT", 422, "VALIDATION_FAILED", ["body", "TOO_MANY_FIELDS"]],
    ["FST_INVALID_MULTIPART_CONTENT_TYPE", 415, "UNSUPPORTED_FILE_TYPE", undefined],
    ["FST_MP_PREMATURE_CLOSE", 422, "VALIDATION_FAILED", undefined],
    ["FST_PROTO_VIOLATION", 422, "VALIDATION_FAILED", undefined],
  ])("%s is %i %s", async (thrown, status, code, field) => {
    const logs = captureLogs();
    app = buildApp({ logger: { level: "info", stream: logs.stream } });
    app.get("/upload", async () => {
      // @fastify/multipart sets a 413 status on its size errors; the rest are matched by code.
      throw Object.assign(new Error("x"), {
        code: thrown,
        ...(status === 413 && { statusCode: 413 }),
      });
    });

    const response = await app.inject({ method: "GET", url: "/upload" });
    const problem = ProblemSchema.parse(response.json());

    expect(response.statusCode).toBe(status);
    expect(problem.code).toBe(code);
    expect(fieldsOf(response.json())).toEqual(field && [field]);
    expect(response.headers["connection"] === "close").toBe(status === 413);
  });
});

describe("mapError", () => {
  it.each([undefined, null, "boom", 7])("treats a thrown %s as INTERNAL_ERROR", (thrown) => {
    expect(mapError(thrown)).toEqual({ code: "INTERNAL_ERROR" });
  });
});
