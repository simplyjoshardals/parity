import { ERROR_STATUS, ProblemSchema } from "@parity/contracts";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp, LOG_REDACTION, type App } from "../src/app.js";
import { ProblemError } from "../src/problem.js";
import { captureLogs } from "./helpers.js";

const ID_FORMAT = /^c-[0-9a-f]{8}$/;

let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function quietApp(options: Parameters<typeof buildApp>[0] = {}): App {
  app = buildApp({ logger: false, ...options });
  return app;
}

describe("health", () => {
  it("/healthz answers ok and never runs a readiness check", async () => {
    let calls = 0;
    const api = quietApp({
      readiness: [
        {
          name: "database",
          check: async () => {
            calls += 1;
          },
        },
      ],
    });

    const response = await api.inject({ method: "GET", url: "/healthz" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual({ status: "ok" });
    expect(calls).toBe(0);
  });

  it("/readyz is ready when every check passes, and names them", async () => {
    const api = quietApp({ readiness: [{ name: "database", check: async () => {} }] });

    const response = await api.inject({ method: "GET", url: "/readyz" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok", checks: { database: "ok" } });
  });

  it("/readyz with no checks is ready as soon as the process is up", async () => {
    const response = await quietApp().inject({ method: "GET", url: "/readyz" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok", checks: {} });
  });

  it("/readyz answers 503 SERVICE_UNAVAILABLE and keeps the reason out of the body", async () => {
    const logs = captureLogs();
    const api = quietApp({
      logger: { level: "info", stream: logs.stream },
      readiness: [
        {
          name: "database",
          check: async () => {
            throw new Error("connect refused for user api, password=hunter2");
          },
        },
      ],
    });

    const response = await api.inject({ method: "GET", url: "/readyz" });
    const body = response.json<Record<string, unknown>>();

    expect(response.statusCode).toBe(503);
    expect(response.headers["content-type"]).toContain("application/problem+json");
    expect(body["code"]).toBe("SERVICE_UNAVAILABLE");
    expect(body["status"]).toBe(503);
    expect(body["detail"]).toBe("Not ready: database.");
    expect(response.body).not.toContain("hunter2");
    // The reason is for the operator: it is in the log, tagged with the same correlation id.
    const warning = logs.lines().find((line) => line["msg"] === "readiness check failed");
    expect(warning).toMatchObject({ check: "database", correlationId: body["correlationId"] });
  });

  it("/readyz fails a check that never answers, instead of hanging", async () => {
    const api = quietApp({
      readinessTimeoutMs: 20,
      readiness: [{ name: "database", check: () => new Promise<void>(() => {}) }],
    });

    const response = await api.inject({ method: "GET", url: "/readyz" });

    expect(response.statusCode).toBe(503);
    expect(response.json<{ code: string }>().code).toBe("SERVICE_UNAVAILABLE");
  });

  it("/readyz reports every failing check, and passes the healthy ones through", async () => {
    const api = quietApp({
      readiness: [
        { name: "database", check: async () => {} },
        {
          name: "queue",
          check: async () => {
            throw new Error("down");
          },
        },
      ],
    });

    const response = await api.inject({ method: "GET", url: "/readyz" });

    expect(response.statusCode).toBe(503);
    expect(response.json<{ detail: string }>().detail).toBe("Not ready: queue.");
  });
});

describe("unknown routes", () => {
  it("answer problem+json with a NOT_FOUND code", async () => {
    const response = await quietApp().inject({ method: "GET", url: "/api/v1/nope" });
    const body = response.json<Record<string, unknown>>();

    expect(response.statusCode).toBe(404);
    expect(response.headers["content-type"]).toContain("application/problem+json");
    expect(body).toMatchObject({
      type: "https://parity.example/problems/not-found",
      title: "Not found",
      status: 404,
      code: "NOT_FOUND",
    });
    expect(typeof body["detail"]).toBe("string");
    expect(body["correlationId"]).toBe(response.headers["x-correlation-id"]);
  });

  it("answer the same way for any method", async () => {
    const response = await quietApp().inject({ method: "POST", url: "/nope", payload: {} });

    expect(response.statusCode).toBe(404);
    expect(response.json<{ code: string }>().code).toBe("NOT_FOUND");
  });
});

describe("correlation id", () => {
  it("is echoed on the header and in the error body", async () => {
    const response = await quietApp().inject({
      method: "GET",
      url: "/nope",
      headers: { "x-correlation-id": "abc-123.DEF_456" },
    });

    expect(response.headers["x-correlation-id"]).toBe("abc-123.DEF_456");
    expect(response.json<{ correlationId: string }>().correlationId).toBe("abc-123.DEF_456");
  });

  it("is echoed on successful responses too", async () => {
    const response = await quietApp().inject({
      method: "GET",
      url: "/healthz",
      headers: { "x-correlation-id": "from-the-caller" },
    });

    expect(response.headers["x-correlation-id"]).toBe("from-the-caller");
  });

  it("is generated when the caller sends none, and differs per request", async () => {
    const api = quietApp();

    const first = await api.inject({ method: "GET", url: "/healthz" });
    const second = await api.inject({ method: "GET", url: "/healthz" });

    expect(first.headers["x-correlation-id"]).toMatch(ID_FORMAT);
    expect(second.headers["x-correlation-id"]).toMatch(ID_FORMAT);
    expect(first.headers["x-correlation-id"]).not.toBe(second.headers["x-correlation-id"]);
  });

  it.each([
    ["spaces", "has a space"],
    ["too long", "x".repeat(65)],
    ["non-ASCII", "café-1"],
    ["a comma (merged duplicate headers)", "one,two"],
    ["a slash", "a/b"],
    ["empty", ""],
  ])("is replaced when the caller's id is unsafe: %s", async (_label, unsafe) => {
    const response = await quietApp().inject({
      method: "GET",
      url: "/healthz",
      headers: { "x-correlation-id": unsafe },
    });

    expect(response.headers["x-correlation-id"]).toMatch(ID_FORMAT);
  });

  it("accepts the longest allowed id, 64 characters", async () => {
    const id = "a".repeat(64);
    const response = await quietApp().inject({
      method: "GET",
      url: "/healthz",
      headers: { "x-correlation-id": id },
    });

    expect(response.headers["x-correlation-id"]).toBe(id);
  });
});

describe("error handler", () => {
  it("turns an unexpected exception into INTERNAL_ERROR without leaking it", async () => {
    const logs = captureLogs();
    const api = quietApp({ logger: { level: "info", stream: logs.stream } });
    api.get("/boom", async () => {
      throw new Error("insert failed for password=hunter2 in /srv/app/secret.ts");
    });

    const response = await api.inject({ method: "GET", url: "/boom" });
    const body = response.json<Record<string, unknown>>();

    expect(response.statusCode).toBe(500);
    expect(response.headers["content-type"]).toContain("application/problem+json");
    expect(body["code"]).toBe("INTERNAL_ERROR");
    expect(body["correlationId"]).toBe(response.headers["x-correlation-id"]);
    expect(response.body).not.toContain("hunter2");
    expect(response.body).not.toContain("/srv/app");
    expect(response.body).not.toContain("stack");
    // The real error is in the log, with the id that the caller was shown.
    const logged = logs.lines().find((line) => line["msg"] === "unhandled error");
    expect(logged).toMatchObject({ level: 50, correlationId: body["correlationId"] });
  });

  it("answers a thrown ProblemError with its own code, detail and field errors", async () => {
    const api = quietApp();
    api.get("/conflict", async () => {
      throw new ProblemError("VALIDATION_FAILED", "Check the highlighted fields.", [
        { path: "items[1].recordId", code: "ALREADY_MATCHED", message: "Matched in MTH-0012" },
      ]);
    });

    const response = await api.inject({ method: "GET", url: "/conflict" });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      code: "VALIDATION_FAILED",
      detail: "Check the highlighted fields.",
      errors: [{ path: "items[1].recordId", code: "ALREADY_MATCHED" }],
    });
  });

  it("omits `errors` when there are none", async () => {
    const response = await quietApp().inject({ method: "GET", url: "/nope" });

    expect(response.json()).not.toHaveProperty("errors");
  });

  it("maps a body that is not valid JSON to VALIDATION_FAILED (422)", async () => {
    const api = quietApp();
    api.post("/echo", async (request) => request.body);

    const response = await api.inject({
      method: "POST",
      url: "/echo",
      headers: { "content-type": "application/json" },
      payload: "{not json",
    });

    expect(response.statusCode).toBe(422);
    expect(response.json<{ code: string }>().code).toBe("VALIDATION_FAILED");
    expect(response.body).not.toContain("FST_ERR");
  });

  describe("a schema failure", () => {
    function itemsApp(): App {
      const api = quietApp();
      api.post(
        "/items",
        {
          schema: {
            body: {
              type: "object",
              required: ["reason", "items"],
              properties: {
                reason: { type: "string" },
                items: {
                  type: "array",
                  items: {
                    type: "object",
                    required: ["recordId"],
                    properties: { recordId: { type: "string" } },
                  },
                },
              },
            },
          },
        },
        async () => ({ ok: true }),
      );
      return api;
    }

    it("is VALIDATION_FAILED (422) and names a missing field", async () => {
      const response = await itemsApp().inject({
        method: "POST",
        url: "/items",
        payload: { items: [] },
      });
      const body = response.json<{ code: string; errors: unknown[] }>();

      expect(response.statusCode).toBe(422);
      expect(body.code).toBe("VALIDATION_FAILED");
      expect(body.errors).toEqual([
        { path: "reason", code: "REQUIRED", message: "must have required property 'reason'" },
      ]);
    });

    it("uses the contract's notation for a nested path", async () => {
      const response = await itemsApp().inject({
        method: "POST",
        url: "/items",
        payload: { reason: "r", items: [{ recordId: "a" }, {}] },
      });

      expect(response.statusCode).toBe(422);
      expect(response.json<{ errors: unknown[] }>().errors).toEqual([
        {
          path: "items[1].recordId",
          code: "REQUIRED",
          message: "must have required property 'recordId'",
        },
      ]);
    });
  });

  it("maps a body over the route limit to FILE_TOO_LARGE (413)", async () => {
    const api = quietApp();
    api.post("/small", { bodyLimit: 16 }, async () => ({ ok: true }));

    const response = await api.inject({
      method: "POST",
      url: "/small",
      payload: { padding: "x".repeat(200) },
    });

    expect(response.statusCode).toBe(413);
    expect(response.json<{ code: string }>().code).toBe("FILE_TOO_LARGE");
  });

  it("maps an unsupported content type to UNSUPPORTED_FILE_TYPE (415)", async () => {
    const api = quietApp();
    api.post("/echo", async () => ({ ok: true }));

    const response = await api.inject({
      method: "POST",
      url: "/echo",
      headers: { "content-type": "application/xml" },
      payload: "<a/>",
    });

    expect(response.statusCode).toBe(415);
    expect(response.json<{ code: string }>().code).toBe("UNSUPPORTED_FILE_TYPE");
  });
});

describe("every problem response matches the shared schema", () => {
  it("is parsed by ProblemSchema from @parity/contracts, with status and code consistent", async () => {
    const api = quietApp({
      readiness: [
        {
          name: "database",
          check: async () => {
            throw new Error("down");
          },
        },
      ],
    });
    api.get("/boom", async () => {
      throw new Error("secret");
    });
    api.get("/problem", async () => {
      throw new ProblemError("VALIDATION_FAILED", "Check the fields.", [
        { path: "reason", code: "REQUIRED", message: "Required" },
      ]);
    });
    api.post("/echo", async (request) => request.body);
    api.post("/small", { bodyLimit: 16 }, async () => ({ ok: true }));

    const responses = await Promise.all([
      api.inject({ method: "GET", url: "/nope" }),
      api.inject({ method: "GET", url: "/boom" }),
      api.inject({ method: "GET", url: "/problem" }),
      api.inject({ method: "GET", url: "/readyz" }),
      api.inject({
        method: "POST",
        url: "/echo",
        headers: { "content-type": "application/json" },
        payload: "{not json",
      }),
      api.inject({ method: "POST", url: "/small", payload: { padding: "x".repeat(200) } }),
      api.inject({
        method: "POST",
        url: "/echo",
        headers: { "content-type": "application/xml" },
        payload: "<a/>",
      }),
    ]);

    expect(responses.map((response) => response.statusCode)).toEqual([
      404, 500, 422, 503, 422, 413, 415,
    ]);
    for (const response of responses) {
      const parsed = ProblemSchema.safeParse(response.json());
      expect(parsed.success, response.body).toBe(true);
      if (parsed.success) {
        expect(parsed.data.status).toBe(response.statusCode);
        expect(parsed.data.status).toBe(ERROR_STATUS[parsed.data.code]);
        expect(parsed.data.correlationId).toBe(response.headers["x-correlation-id"]);
      }
    }
  });
});

describe("security headers", () => {
  it("are present on problem responses, not only on successes", async () => {
    const response = await quietApp().inject({ method: "GET", url: "/nope" });

    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["content-security-policy"]).toBeDefined();
    expect(response.headers["x-frame-options"]).toBeDefined();
    expect(response.headers["x-powered-by"]).toBeUndefined();
  });
});

describe("logging", () => {
  it("tags every line of a request with its correlation id, under `correlationId`", async () => {
    const logs = captureLogs();
    const api = quietApp({ logger: { level: "info", stream: logs.stream } });

    await api.inject({
      method: "GET",
      url: "/nope",
      headers: { "x-correlation-id": "trace-me-1", cookie: "session=s3cret-cookie" },
    });
    await api.close();

    const lines = logs.lines().filter((line) => line["correlationId"] === "trace-me-1");
    const messages = lines.map((line) => line["msg"]);
    expect(messages).toContain("incoming request");
    expect(messages).toContain("request completed");
    expect(JSON.stringify(logs.lines())).not.toContain("s3cret-cookie");
  });

  it("does not log probe requests", async () => {
    const logs = captureLogs();
    const api = quietApp({ logger: { level: "info", stream: logs.stream } });

    await api.inject({ method: "GET", url: "/healthz" });
    await api.inject({ method: "GET", url: "/readyz?verbose=1" });

    expect(logs.lines().filter((line) => line["msg"] === "incoming request")).toHaveLength(0);
  });

  it("masks credentials even if a serializer starts logging headers", async () => {
    const logs = captureLogs();
    // Simulates the mistake the redaction guards against: a request serializer that keeps headers.
    const leaky = Fastify({
      logger: {
        level: "info",
        stream: logs.stream,
        redact: LOG_REDACTION,
        serializers: { req: (request) => ({ headers: request.headers }) },
      },
    });
    leaky.get("/", async () => ({ ok: true }));

    await leaky.inject({
      method: "GET",
      url: "/",
      headers: { cookie: "session=s3cret", authorization: "Bearer tok3n", "user-agent": "vitest" },
    });
    await leaky.close();

    const text = JSON.stringify(logs.lines());
    expect(text).toContain("vitest");
    expect(text).not.toContain("s3cret");
    expect(text).not.toContain("tok3n");
    expect(text).toContain("[redacted]");
  });
});
