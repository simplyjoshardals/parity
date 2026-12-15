// Spike 3E, scenario 6 (second half): the generated OpenAPI document matches the contract schemas.
import { ERROR_CODES, MoneySchema, PaginationQuerySchema, ProblemSchema } from "@parity/contracts";
import type { OpenAPIV3_1 } from "openapi-types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { buildContractApp } from "../src/contract-app.ts";
import { AmountRequestSchema } from "../src/contract-plugin.ts";

const app = buildContractApp();
let doc: OpenAPIV3_1.Document;
beforeAll(async () => {
  await app.ready();
  // @fastify/swagger types `swagger()` as the union of 3.0 and 2.0 documents; we asked for 3.1.
  doc = app.swagger() as OpenAPIV3_1.Document;
});
afterAll(async () => {
  expect(app.server.listening).toBe(false);
  await app.close();
});

/** A response or request schema, as the document holds it (never a $ref in this spike). */
function jsonSchemaOf(
  content: Record<string, OpenAPIV3_1.MediaTypeObject> | undefined,
): Record<string, unknown> {
  const schema = content?.["application/json"]?.schema;
  if (schema === undefined || "$ref" in schema) throw new Error("expected an inline JSON schema");
  return { ...schema };
}

function operation(path: string, method: "get" | "post"): OpenAPIV3_1.OperationObject {
  const op = doc.paths?.[path]?.[method];
  if (op === undefined) throw new Error(`no ${method} ${path} in the document`);
  return op;
}

function response(op: OpenAPIV3_1.OperationObject, status: string): OpenAPIV3_1.ResponseObject {
  const found = op.responses?.[status];
  if (found === undefined || "$ref" in found) throw new Error(`no inline ${status} response`);
  return found;
}

describe("the generated OpenAPI document", () => {
  it("is OpenAPI 3.1 and lists exactly the spike routes, not the swagger internals", () => {
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths ?? {}).sort()).toEqual([
      "/api/v1/spike/amounts",
      "/api/v1/spike/records",
      "/api/v1/spike/uploads",
    ]);
  });

  it("describes the request body exactly as the contract schema does", () => {
    const body = operation("/api/v1/spike/amounts", "post").requestBody;
    if (body === undefined || "$ref" in body) throw new Error("expected an inline request body");
    const expected: Record<string, unknown> = {
      ...z.toJSONSchema(AmountRequestSchema, { io: "input", target: "draft-2020-12" }),
    };
    delete expected["$schema"];
    expect(jsonSchemaOf(body.content)).toEqual(expected);
  });

  it("documents minor as a decimal string, never a number", () => {
    const body = jsonSchemaOf(response(operation("/api/v1/spike/amounts", "post"), "200").content);
    expect(body).toMatchObject({
      properties: { minor: { type: "string" } },
      additionalProperties: false,
    });
  });

  it("describes ?limit as it ARRIVES (a digit string) and marks both parameters optional", () => {
    const params = operation("/api/v1/spike/records", "get").parameters ?? [];
    const named = (name: string) =>
      params.find((param) => !("$ref" in param) && param.name === name);
    expect(named("limit")).toMatchObject({
      in: "query",
      required: false,
      schema: { type: "string", pattern: "^\\d{1,3}$" },
    });
    expect(named("cursor")).toMatchObject({ in: "query", required: false });
    // The strict query schema is the source of truth for which parameters exist.
    expect(Object.keys(PaginationQuerySchema.shape).sort()).toEqual(["cursor", "limit"]);
  });

  it("documents the list response with the contract's page shape", () => {
    const body = jsonSchemaOf(response(operation("/api/v1/spike/records", "get"), "200").content);
    expect(body).toMatchObject({
      type: "object",
      required: ["items", "nextCursor"],
      properties: {
        items: { type: "array" },
        nextCursor: { anyOf: [{ type: "string", minLength: 1, maxLength: 512 }, { type: "null" }] },
      },
    });
  });

  it("documents problem responses with the contract's own error codes", () => {
    for (const [path, method, status] of [
      ["/api/v1/spike/amounts", "post", "422"],
      ["/api/v1/spike/records", "get", "422"],
      ["/api/v1/spike/uploads", "post", "413"],
      ["/api/v1/spike/uploads", "post", "415"],
      ["/api/v1/spike/uploads", "post", "422"],
    ] as const) {
      const schema = jsonSchemaOf(response(operation(path, method), status).content);
      expect(schema, `${method} ${path} ${status}`).toMatchObject({
        properties: { code: { enum: [...ERROR_CODES] } },
      });
    }
    // And that the problem shape is the contract's, not a copy: same required keys.
    const required = Object.entries(ProblemSchema.shape)
      .filter(([, schema]) => !schema.safeParse(undefined).success)
      .map(([key]) => key)
      .sort();
    const documented = jsonSchemaOf(
      response(operation("/api/v1/spike/amounts", "post"), "422").content,
    );
    expect([...(documented["required"] as string[])].sort()).toEqual(required);
  });

  it("documents Money the same wherever it appears", () => {
    expect(MoneySchema.safeParse({ minor: "1", currency: "NGN" }).success).toBe(true);
    const list = JSON.stringify(response(operation("/api/v1/spike/records", "get"), "200"));
    expect(list).toContain('"minor":{"type":"string"}');
  });

  // KNOWN GAP, recorded in ADR 0016 (3E): `consumes` alone gives a multipart route no requestBody.
  it("documents the multipart route's responses but has no request body for it yet", () => {
    const op = operation("/api/v1/spike/uploads", "post");
    expect(Object.keys(op.responses ?? {}).sort()).toEqual(["200", "413", "415", "422"]);
    expect(op.requestBody).toBeUndefined();
  });
});
