import { ProblemSchema, RecordRowSchema, pageOf } from "@parity/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp, type App } from "../src/app.js";
import { encodeCursor } from "../src/routes/records/cursor.js";
import { captureLogs } from "./helpers.js";
import { fakeRecords, guid, makeRow } from "./fake-records.js";

const RecordsPage = pageOf(RecordRowSchema);

type Body = { items: { id: string; amount: { minor: string } }[]; nextCursor: string | null };

let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function appWith(
  rowCount: number | ReturnType<typeof makeRow>[],
  options: Parameters<typeof buildApp>[0] = {},
) {
  const rows =
    typeof rowCount === "number"
      ? Array.from({ length: rowCount }, (_, i) => makeRow(i + 1))
      : rowCount;
  const fake = fakeRecords(rows);
  app = buildApp({
    logger: false,
    recordsRepository: fake.repository,
    allowUnauthenticatedDev: true,
    ...options,
  });
  return { api: app, fake, rows };
}

const get = (api: App, url: string, headers: Record<string, string> = {}) =>
  api.inject({ method: "GET", url, headers });

describe("access (the temporary gate)", () => {
  it("refuses with 401 UNAUTHENTICATED when the flag is off, and never asks the database", async () => {
    const { api, fake } = appWith(5, { allowUnauthenticatedDev: false });

    const response = await get(api, "/api/v1/records");
    const problem = ProblemSchema.parse(response.json());

    expect(response.statusCode).toBe(401);
    expect(response.headers["content-type"]).toContain("application/problem+json");
    expect(problem.code).toBe("UNAUTHENTICATED");
    expect(response.body).not.toContain("ref_1");
    expect(fake.calls).toHaveLength(0);
  });

  it("is off by default: building the app with no option refuses", async () => {
    const fake = fakeRecords([makeRow(1)]);
    app = buildApp({ logger: false, recordsRepository: fake.repository });

    const response = await get(app, "/api/v1/records");

    expect(response.statusCode).toBe(401);
    expect(fake.calls).toHaveLength(0);
  });

  it("refuses before it validates: a bad query gets 401, not 422, so nothing leaks to a stranger", async () => {
    const { api } = appWith(5, { allowUnauthenticatedDev: false });

    const response = await get(api, "/api/v1/records?limit=banana&cursor=xx");

    expect(response.statusCode).toBe(401);
  });

  it("is not opened by a cookie or an Authorization header (there is nothing to check them against yet)", async () => {
    const { api, fake } = appWith(5, { allowUnauthenticatedDev: false });

    const response = await get(api, "/api/v1/records", {
      cookie: "session=anything",
      authorization: "Bearer anything",
    });

    expect(response.statusCode).toBe(401);
    expect(fake.calls).toHaveLength(0);
  });

  it("lets a request through when the flag is on, and warns on every request", async () => {
    const logs = captureLogs();
    const { api } = appWith(3, { logger: { level: "info", stream: logs.stream } });

    const first = await get(api, "/api/v1/records");
    await get(api, "/api/v1/records");
    await get(api, "/api/v1/records");

    expect(first.statusCode).toBe(200);
    const warnings = logs
      .lines()
      .filter(
        (line) => line["msg"] === "request allowed without authentication (development flag is on)",
      );
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toMatchObject({
      level: 40,
      correlationId: first.headers["x-correlation-id"],
    });
  });

  it("warns once at startup when the flag is on, and not when it is off", async () => {
    const on = captureLogs();
    const off = captureLogs();
    appWith(1, { logger: { level: "info", stream: on.stream } });
    await app?.close();
    appWith(1, { logger: { level: "info", stream: off.stream }, allowUnauthenticatedDev: false });

    const startup = (lines: ReturnType<typeof on.lines>) =>
      lines.filter(
        (line) =>
          typeof line["msg"] === "string" &&
          line["msg"].startsWith("ALLOW_UNAUTHENTICATED_DEV is on"),
      );
    expect(startup(on.lines())).toHaveLength(1);
    expect(startup(off.lines())).toHaveLength(0);
  });

  it("does not exist at all when no repository is given", async () => {
    app = buildApp({ logger: false });

    expect((await get(app, "/api/v1/records")).statusCode).toBe(404);
  });
});

describe("what a record looks like on the wire", () => {
  it("is the contract's row, with money as decimal strings", async () => {
    const { api } = appWith([
      makeRow(1, {
        amountMinor: 970000n,
        netMinor: 955000n,
        occurredAt: "2026-11-03T13:20:00.000000Z",
        valueDate: null,
        reference: null,
      }),
    ]);

    const response = await get(api, "/api/v1/records");
    const body = response.json<Body>();

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(RecordsPage.safeParse(body).success).toBe(true);
    expect(body.items[0]).toMatchObject({
      amount: { minor: "970000", currency: "NGN" },
      net: { minor: "955000", currency: "NGN" },
      occurredAt: "2026-11-03T13:20:00Z",
      valueDate: null,
      reference: null,
      voided: false,
    });
    expect(body.items[0]).not.toHaveProperty("trail");
  });

  it("sends no JSON number for any amount, and keeps a bigint past 2^53 exact", async () => {
    const huge = 9007199254740993n;
    const { api } = appWith([makeRow(1, { amountMinor: huge, netMinor: huge })]);

    const response = await get(api, "/api/v1/records");

    expect(response.body).toContain('"minor":"9007199254740993"');
    expect(response.body).not.toMatch(/"minor":\d/);
    expect(response.body).not.toContain("9007199254740992"); // what a float would have made of it
  });

  it("carries the correlation id like every other response", async () => {
    const { api } = appWith(1);

    const response = await get(api, "/api/v1/records", { "x-correlation-id": "list-1" });

    expect(response.headers["x-correlation-id"]).toBe("list-1");
  });

  it("answers an empty list with no items and no next cursor", async () => {
    const { api } = appWith(0);

    const response = await get(api, "/api/v1/records");

    expect(response.json()).toEqual({ items: [], nextCursor: null });
  });
});

describe("the response schema", () => {
  it("drops a column the repository returns but the contract does not list", async () => {
    const stored = { ...makeRow(1), rawPayload: "never-send-this" };
    const { api } = appWith([stored]);

    const response = await get(api, "/api/v1/records");

    expect(response.statusCode).toBe(200);
    expect(response.json<Body>().items[0]).not.toHaveProperty("rawPayload");
    expect(response.body).not.toContain("never-send-this");
  });

  it("answers 500 and logs why when a stored row breaks the contract", async () => {
    const logs = captureLogs();
    const { api } = appWith([makeRow(1, { externalId: "" })], {
      logger: { level: "info", stream: logs.stream },
    });

    const response = await get(api, "/api/v1/records");

    expect(response.statusCode).toBe(500);
    expect(ProblemSchema.parse(response.json()).code).toBe("INTERNAL_ERROR");
    expect(response.body).not.toContain("externalId");
    expect(logs.lines().map((line) => line["msg"])).toContain(
      "the response did not match its schema",
    );
  });
});

describe("pagination", () => {
  it("defaults to 50 and says there is more", async () => {
    const { api, fake } = appWith(120);

    const body = (await get(api, "/api/v1/records")).json<Body>();

    expect(fake.calls[0]?.limit).toBe(50);
    expect(body.items).toHaveLength(50);
    expect(typeof body.nextCursor).toBe("string");
  });

  async function walk(api: App, limit: number) {
    const pages: Body[] = [];
    let cursor: string | null = null;
    do {
      const url: string = `/api/v1/records?limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`;
      const response = await get(api, url);
      expect(response.statusCode).toBe(200);
      const body: Body = response.json<Body>();
      pages.push(body);
      cursor = body.nextCursor;
      expect(pages.length).toBeLessThan(500);
    } while (cursor);
    return pages;
  }

  it.each([1, 2, 7, 10, 29, 30, 31, 100])(
    "walks all 30 records with limit=%i: every record once, in order, last page has no cursor",
    async (limit) => {
      const { api, rows } = appWith(30);

      const pages = await walk(api, limit);
      const ids = pages.flatMap((page) => page.items.map((item) => item.id));
      const expected = [...rows]
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
        .map((row) => row.id);

      expect(ids).toEqual(expected);
      expect(new Set(ids).size).toBe(30);
      expect(pages.at(-1)?.nextCursor).toBeNull();
      expect(pages.slice(0, -1).every((page) => page.nextCursor !== null)).toBe(true);
    },
  );

  it("does not add an empty last page when the total is an exact multiple of the limit", async () => {
    const { api } = appWith(30);

    const pages = await walk(api, 10);

    expect(pages.map((page) => page.items.length)).toEqual([10, 10, 10]);
  });

  it("breaks ties on id, so records with the same time are neither skipped nor repeated", async () => {
    const sameTime = "2026-11-03T13:20:00.000000Z";
    const rows = [1, 2, 3, 4, 5].map((n) => makeRow(n, { occurredAt: sameTime }));
    const { api } = appWith(rows);

    const pages = await walk(api, 1);
    const ids = pages.flatMap((page) => page.items.map((item) => item.id));

    expect(ids).toEqual([5, 4, 3, 2, 1].map(guid));
  });

  it("separates rows that differ only by a microsecond", async () => {
    const rows = [
      makeRow(1, { occurredAt: "2026-11-03T13:20:00.000001Z" }),
      makeRow(2, { occurredAt: "2026-11-03T13:20:00.000002Z" }),
      makeRow(3, { occurredAt: "2026-11-03T13:20:00.000003Z" }),
    ];
    const { api } = appWith(rows);

    const ids = (await walk(api, 1)).flatMap((page) => page.items.map((item) => item.id));

    expect(ids).toEqual([3, 2, 1].map(guid));
  });

  it("hands the repository exactly the position its own cursor named", async () => {
    const { api, fake } = appWith(30);

    const first = (await get(api, "/api/v1/records?limit=10")).json<Body>();
    await get(api, `/api/v1/records?limit=10&cursor=${first.nextCursor}`);

    const lastOfFirstPage = first.items[9];
    expect(fake.calls[1]?.after?.id).toBe(lastOfFirstPage?.id);
  });

  it.each(["1", "100"])("accepts limit=%s", async (limit) => {
    const { api } = appWith(3);

    expect((await get(api, `/api/v1/records?limit=${limit}`)).statusCode).toBe(200);
  });
});

describe("bad input is refused before the database is asked", () => {
  async function refused(url: string) {
    const { api, fake } = appWith(5);
    const response = await get(api, url);
    expect(fake.calls).toHaveLength(0);
    return response;
  }

  it.each([
    ["zero", "limit=0"],
    ["over the maximum", "limit=101"],
    ["negative", "limit=-1"],
    ["a decimal", "limit=5.5"],
    ["an exponent", "limit=1e1"],
    ["letters", "limit=abc"],
    ["empty", "limit="],
    ["given twice", "limit=1&limit=2"],
  ])("limit: %s -> 422 naming the parameter", async (_label, query) => {
    const response = await refused(`/api/v1/records?${query}`);
    const problem = ProblemSchema.parse(response.json());

    expect(response.statusCode).toBe(422);
    expect(problem.code).toBe("VALIDATION_FAILED");
    expect(problem.errors?.[0]?.path).toBe("limit");
  });

  it("refuses an empty cursor", async () => {
    const response = await refused("/api/v1/records?cursor=");

    expect(response.statusCode).toBe(422);
    expect(response.json<{ errors: { path: string }[] }>().errors[0]?.path).toBe("cursor");
  });

  it("refuses a parameter it does not know yet, naming each one (filters arrive in T2.x)", async () => {
    const response = await refused("/api/v1/records?kind=bank_credit&page=2&limit=5");
    const problem = ProblemSchema.parse(response.json());

    expect(response.statusCode).toBe(422);
    expect(problem.errors?.map((error) => [error.path, error.code]).sort()).toEqual([
      ["kind", "UNKNOWN_PARAMETER"],
      ["page", "UNKNOWN_PARAMETER"],
    ]);
  });

  it.each([
    ["not base64", "%20%20"],
    ["base64 of text", Buffer.from("hello").toString("base64url")],
    [
      "a cursor with an extra key",
      Buffer.from(JSON.stringify({ t: "2026-11-03T13:20:00.000000Z", i: guid(1), x: 1 })).toString(
        "base64url",
      ),
    ],
    [
      "an impossible date",
      Buffer.from(JSON.stringify({ t: "2026-02-30T13:20:00.000000Z", i: guid(1) })).toString(
        "base64url",
      ),
    ],
    [
      "SQL in the id",
      Buffer.from(JSON.stringify({ t: "2026-11-03T13:20:00.000000Z", i: "' OR 1=1 --" })).toString(
        "base64url",
      ),
    ],
  ])("refuses a cursor that is %s with INVALID_CURSOR", async (_label, cursor) => {
    const response = await refused(`/api/v1/records?cursor=${cursor}`);
    const problem = ProblemSchema.parse(response.json());

    expect(response.statusCode).toBe(422);
    expect(problem.errors).toEqual([
      expect.objectContaining({ path: "cursor", code: "INVALID_CURSOR" }),
    ]);
  });

  it.each([
    ["limit=abc", "The query string did not pass validation."],
    ["cursor=xx", "The cursor is not valid."],
    ["cursor=xx&limit=abc", "The query string did not pass validation."],
  ])("words the problem for %s", async (query, detail) => {
    const response = await refused(`/api/v1/records?${query}`);

    expect(ProblemSchema.parse(response.json()).detail).toBe(detail);
  });

  it("reports a bad limit and a bad cursor together", async () => {
    const response = await refused("/api/v1/records?limit=abc&cursor=xx");
    const paths = ProblemSchema.parse(response.json()).errors?.map((error) => error.path);

    expect([...new Set(paths)].sort()).toEqual(["cursor", "limit"]);
  });

  it("accepts a well-formed cursor it never issued (it is only a position)", async () => {
    const { api, fake } = appWith(5);
    const cursor = encodeCursor({ occurredAt: "2026-11-03T13:20:00.000000Z", id: guid(2) });

    const response = await get(api, `/api/v1/records?cursor=${cursor}`);

    expect(response.statusCode).toBe(200);
    expect(fake.calls).toHaveLength(1);
  });
});

describe("when the database fails", () => {
  it("answers 500 INTERNAL_ERROR and leaks nothing", async () => {
    app = buildApp({
      logger: false,
      allowUnauthenticatedDev: true,
      recordsRepository: {
        list: async () => {
          throw new Error("connection refused for recon_api_login password=hunter2");
        },
      },
    });

    const response = await get(app, "/api/v1/records");

    expect(response.statusCode).toBe(500);
    expect(ProblemSchema.parse(response.json()).code).toBe("INTERNAL_ERROR");
    expect(response.body).not.toContain("hunter2");
    expect(response.body).not.toContain("recon_api_login");
  });
});
