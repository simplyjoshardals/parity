// Spike 3E, scenario 6: the contract schemas, through real routes, with inject() only.
import { ERROR_CODES, type PaginationQuery } from "@parity/contracts";
import type { FastifyInstance } from "fastify";
import { isResponseSerializationError } from "fastify-type-provider-zod";
import { afterEach, describe, expect, it } from "vitest";
import { buildContractApp } from "../src/contract-app.ts";
import { mapError, SpikeProblemError } from "../src/problem-map.ts";
import { expectProblem, LogCapture, storedRecord } from "./contract-helpers.ts";

const apps: FastifyInstance[] = [];
function build(options: Parameters<typeof buildContractApp>[0] = {}): FastifyInstance {
  const app = buildContractApp(options);
  apps.push(app);
  return app;
}
afterEach(async () => {
  for (const app of apps.splice(0)) {
    expect(app.server.listening, "the spike must never open a port").toBe(false);
    await app.close();
  }
});

const AMOUNTS = "/api/v1/spike/amounts";
const RECORDS = "/api/v1/spike/records";

describe("POST /api/v1/spike/amounts: Money as a request body", () => {
  it("accepts a well-formed amount and returns it", async () => {
    const response = await build().inject({
      method: "POST",
      url: AMOUNTS,
      payload: { minor: "970000", currency: "NGN" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ minor: "970000", currency: "NGN" });
  });

  it("drops a field the handler leaked, because the response schema strips it", async () => {
    const response = await build().inject({
      method: "POST",
      url: AMOUNTS,
      payload: { minor: "1", currency: "NGN" },
    });
    expect(response.body).not.toContain("ledgerNote");
    expect(response.body).not.toContain("internal only");
  });

  // ADR 0006 / T0.7: a float must be refused through a route, not only by the bare schema.
  it.each([
    ["a JSON number", 970000],
    ["a float", 12.5],
    ["a float as a string", "12.50"],
    ["exponent notation", "1e3"],
    ["a leading zero", "007"],
    ["a space", " 7"],
    ["an empty string", ""],
    ["null", null],
  ])("rejects minor given as %s with VALIDATION_FAILED at path minor", async (_label, minor) => {
    const response = await build().inject({
      method: "POST",
      url: AMOUNTS,
      payload: { minor, currency: "NGN" },
    });
    const problem = expectProblem(response, 422, "VALIDATION_FAILED");
    expect(problem.errors?.map((error) => error.path)).toEqual(["minor"]);
  });

  it("reports every failing field at once, not only the first", async () => {
    const response = await build().inject({
      method: "POST",
      url: AMOUNTS,
      payload: { minor: 1.5, currency: "ngn" },
    });
    const problem = expectProblem(response, 422, "VALIDATION_FAILED");
    expect(problem.errors?.map((error) => error.path).sort()).toEqual(["currency", "minor"]);
  });

  it("names a missing field", async () => {
    const response = await build().inject({
      method: "POST",
      url: AMOUNTS,
      payload: { currency: "NGN" },
    });
    const problem = expectProblem(response, 422, "VALIDATION_FAILED");
    expect(problem.errors).toEqual([
      { path: "minor", code: "REQUIRED", message: expect.any(String) as string },
    ]);
  });

  it("rejects an unknown body key by its own name", async () => {
    const response = await build().inject({
      method: "POST",
      url: AMOUNTS,
      payload: { minor: "1", currency: "NGN", extra: true },
    });
    const problem = expectProblem(response, 422, "VALIDATION_FAILED");
    expect(problem.errors).toEqual([
      { path: "extra", code: "UNKNOWN_PARAMETER", message: expect.any(String) as string },
    ]);
  });

  it("tells a missing value (REQUIRED) from a wrong one (INVALID_TYPE)", async () => {
    const app = build();
    const missing = await app.inject({
      method: "POST",
      url: AMOUNTS,
      payload: { currency: "NGN" },
    });
    const wrong = await app.inject({
      method: "POST",
      url: AMOUNTS,
      payload: { minor: 970000, currency: "NGN" },
    });
    const nul = await app.inject({
      method: "POST",
      url: AMOUNTS,
      payload: { minor: null, currency: "NGN" },
    });
    expect(expectProblem(missing, 422, "VALIDATION_FAILED").errors?.[0]?.code).toBe("REQUIRED");
    expect(expectProblem(wrong, 422, "VALIDATION_FAILED").errors?.[0]?.code).toBe("INVALID_TYPE");
    expect(expectProblem(nul, 422, "VALIDATION_FAILED").errors?.[0]?.code).toBe("INVALID_TYPE");
  });

  it("rejects a body that is not an object, with the whole body as the path", async () => {
    const response = await build().inject({
      method: "POST",
      url: AMOUNTS,
      payload: "hello",
      headers: { "content-type": "text/plain" },
    });
    const problem = expectProblem(response, 422, "VALIDATION_FAILED");
    expect(problem.errors?.map((error) => error.path)).toEqual(["body"]);
  });

  it.each([
    ["invalid JSON", "{"],
    ["an empty body", ""],
    ["a poisoned prototype", '{"minor":"1","currency":"NGN","__proto__":{"x":1}}'],
  ])("answers %s with VALIDATION_FAILED, not a 500", async (_label, payload) => {
    const response = await build().inject({
      method: "POST",
      url: AMOUNTS,
      payload,
      headers: { "content-type": "application/json" },
    });
    expectProblem(response, 422, "VALIDATION_FAILED");
  });

  it("refuses a content type it has no parser for with UNSUPPORTED_FILE_TYPE", async () => {
    const response = await build().inject({
      method: "POST",
      url: AMOUNTS,
      payload: "<x/>",
      headers: { "content-type": "application/xml" },
    });
    expectProblem(response, 415, "UNSUPPORTED_FILE_TYPE");
  });

  it("carries a non-empty correlation id and never leaks the schema internals", async () => {
    const response = await build().inject({ method: "POST", url: AMOUNTS, payload: { minor: 1 } });
    const problem = expectProblem(response, 422, "VALIDATION_FAILED");
    expect(problem.correlationId.length).toBeGreaterThan(0);
    expect(response.body).not.toContain("zodError");
    expect(response.body).not.toContain("schemaPath");
  });
});

describe("GET /api/v1/spike/records: PaginationQuerySchema and pageOf(RecordRowSchema)", () => {
  const rows = [1, 2, 3].map(storedRecord);

  it("applies the default limit and hands the handler a NUMBER", async () => {
    const seen: PaginationQuery[] = [];
    const response = await build({ rows, onQuery: (query) => seen.push(query) }).inject({
      method: "GET",
      url: RECORDS,
    });
    expect(response.statusCode).toBe(200);
    expect(seen).toEqual([{ limit: 50 }]);
    expect(response.json<{ items: unknown[] }>().items).toHaveLength(3);
  });

  it("turns ?limit=2 into the number 2 (no Ajv coercion involved)", async () => {
    const seen: PaginationQuery[] = [];
    const response = await build({ rows, onQuery: (query) => seen.push(query) }).inject({
      method: "GET",
      url: `${RECORDS}?limit=2`,
    });
    expect(seen).toEqual([{ limit: 2 }]);
    expect(typeof seen[0]?.limit).toBe("number");
    expect(response.json<{ items: unknown[]; nextCursor: string }>()).toMatchObject({
      nextCursor: "spike-next",
    });
  });

  it("strips a column the repository returned but the contract does not contain", async () => {
    const response = await build({ rows }).inject({ method: "GET", url: RECORDS });
    expect(response.body).not.toContain("rawPayload");
    expect(response.body).not.toContain("never leave the server");
    const first = response.json<{ items: Record<string, unknown>[] }>().items[0];
    expect(first).toMatchObject({ amount: { minor: "970000", currency: "NGN" } });
  });

  it.each(["0", "101", "-1", "1e1", " 7", "abc", "1.5", "1000", ""])(
    "rejects limit=%j with a field error at path limit",
    async (limit) => {
      const response = await build({ rows }).inject({
        method: "GET",
        url: `${RECORDS}?limit=${encodeURIComponent(limit)}`,
      });
      const problem = expectProblem(response, 422, "VALIDATION_FAILED");
      expect(problem.errors?.map((error) => error.path)).toEqual(["limit"]);
    },
  );

  it("reports unknown parameters by name, together with a bad limit", async () => {
    const response = await build({ rows }).inject({
      method: "GET",
      url: `${RECORDS}?status=open&limit=0&sort=amount`,
    });
    const problem = expectProblem(response, 422, "VALIDATION_FAILED");
    expect(problem.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "status", code: "UNKNOWN_PARAMETER" }),
        expect.objectContaining({ path: "sort", code: "UNKNOWN_PARAMETER" }),
        expect.objectContaining({ path: "limit" }),
      ]),
    );
    expect(problem.errors).toHaveLength(3);
  });

  it("answers 500 INTERNAL_ERROR, without detail, when the handler breaks the response schema", async () => {
    const log = new LogCapture();
    // Simulates a repository bug: `minor` comes back as a number. Cast on purpose, test only.
    const broken = {
      ...storedRecord(1),
      amount: { minor: 970000, currency: "NGN" },
    } as unknown as ReturnType<typeof storedRecord>;
    const response = await build({ rows: [broken], logStream: log }).inject({
      method: "GET",
      url: RECORDS,
    });
    expectProblem(response, 500, "INTERNAL_ERROR");
    expect(response.body).not.toContain("970000");
    expect(response.body).not.toContain("minor");
    // The mistake is logged for the team, with the right label.
    expect(log.text()).toContain("the response did not match its schema");
  });
});

describe("everything else", () => {
  it("answers an unknown route with a NOT_FOUND problem", async () => {
    const response = await build().inject({ method: "GET", url: "/api/v1/spike/nothing" });
    expectProblem(response, 404, "NOT_FOUND");
  });

  it("scopes the multipart parser to the upload route", async () => {
    const response = await build().inject({
      method: "POST",
      url: AMOUNTS,
      payload: "--x--",
      headers: { "content-type": "multipart/form-data; boundary=x" },
    });
    expectProblem(response, 415, "UNSUPPORTED_FILE_TYPE");
  });
});

describe("mapError is total", () => {
  it.each([
    ["a string", "boom"],
    ["null", null],
    ["undefined", undefined],
    ["a number", 42],
  ])("turns %s into INTERNAL_ERROR", (_label, thrown) => {
    expect(mapError(thrown).code).toBe("INTERNAL_ERROR");
  });

  it("keeps the code and the field errors of an error a route threw itself", () => {
    const mapped = mapError(
      new SpikeProblemError("VALIDATION_FAILED", [{ path: "a", code: "X", message: "m" }]),
    );
    expect(mapped).toMatchObject({ code: "VALIDATION_FAILED", errors: [{ path: "a" }] });
  });

  // Why mapError checks isRecord first: the library helper throws on a primitive.
  it("documents that the type provider's isResponseSerializationError throws on a primitive", () => {
    expect(() => isResponseSerializationError("boom" as never)).toThrow(TypeError);
  });
});

describe("the contract's error table", () => {
  it("is what the mapper's codes are checked against", () => {
    for (const code of [
      "VALIDATION_FAILED",
      "FILE_TOO_LARGE",
      "UNSUPPORTED_FILE_TYPE",
      "NOT_FOUND",
      "INTERNAL_ERROR",
    ]) {
      expect(ERROR_CODES).toContain(code);
    }
  });
});
