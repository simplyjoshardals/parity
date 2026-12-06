import { ProblemSchema, RecordRowSchema, pageOf } from "@parity/contracts";
import { createPrismaClient, listRecords } from "@parity/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, type App } from "../src/app.js";

// The Done-when of T0.8, against a real database: the endpoint returns the 29 seeded records with
// money as strings. Runs only when SUITE_DATABASE_URL is set (`pnpm test:db`); see
// packages/db/test/records.db.test.ts for how that database is built and why this is safe.

const url = process.env["SUITE_DATABASE_URL"];
const RecordsPage = pageOf(RecordRowSchema);
type Page = {
  items: {
    id: string;
    externalId: string;
    accountName: string;
    occurredAt: string;
    amount: { minor: string; currency: string };
  }[];
  nextCursor: string | null;
};

describe.skipIf(!url)("GET /api/v1/records against the seeded scratch database", () => {
  const prisma = url ? createPrismaClient(url) : undefined;
  let open: App;
  let closed: App;

  beforeAll(() => {
    if (!prisma) throw new Error("SUITE_DATABASE_URL is not set");
    const recordsRepository = {
      list: (input: Parameters<typeof listRecords>[1]) => listRecords(prisma, input),
    };
    open = buildApp({ logger: false, allowUnauthenticatedDev: true, recordsRepository });
    closed = buildApp({ logger: false, allowUnauthenticatedDev: false, recordsRepository });
  });
  afterAll(async () => {
    await open?.close();
    await closed?.close();
    await prisma?.$disconnect();
  });

  const get = (api: App, path: string) => api.inject({ method: "GET", url: path });

  it("returns the 29 seeded records with money as strings", async () => {
    const response = await get(open, "/api/v1/records?limit=100");
    const body = response.json<Page>();

    expect(response.statusCode).toBe(200);
    expect(body.items).toHaveLength(29);
    expect(body.nextCursor).toBeNull();
    expect(RecordsPage.safeParse(body).success).toBe(true);
    for (const item of body.items) {
      expect(typeof item.amount.minor).toBe("string");
      expect(item.amount.minor).toMatch(/^[1-9]\d*$/);
      expect(item.accountName.length).toBeGreaterThan(0);
    }
    expect(response.body).not.toMatch(/"minor":\d/);
  });

  it("sums to exactly what the database holds, checked by an independent query", async () => {
    const response = await get(open, "/api/v1/records?limit=100");
    const apiTotal = response
      .json<Page>()
      .items.reduce((sum, item) => sum + BigInt(item.amount.minor), 0n);

    const [row] = await prisma!.$queryRaw<{ total: string }[]>`
      SELECT coalesce(sum(amount_minor), 0)::text AS total FROM source_record WHERE voided_at IS NULL`;

    expect(apiTotal.toString()).toBe(row?.total);
  });

  it("shows a known record in the shape the contract promises", async () => {
    const order = (await get(open, "/api/v1/records?limit=100"))
      .json<Page>()
      .items.find((item) => item.externalId === "ORD-1001");

    expect(order).toMatchObject({
      amount: { minor: "500000", currency: "NGN" },
      occurredAt: "2026-11-02T09:15:00Z",
    });
  });

  it("pages through all 29 with cursors, in the same order as one big page", async () => {
    const all = (await get(open, "/api/v1/records?limit=100"))
      .json<Page>()
      .items.map((item) => item.id);
    const paged: string[] = [];
    let cursor: string | null = null;
    let requests = 0;
    do {
      const path: string = `/api/v1/records?limit=10${cursor ? `&cursor=${cursor}` : ""}`;
      const body: Page = (await get(open, path)).json<Page>();
      paged.push(...body.items.map((item) => item.id));
      cursor = body.nextCursor;
      requests += 1;
    } while (cursor && requests < 10);

    expect(requests).toBe(3);
    expect(paged).toEqual(all);
  });

  it("refuses a request when the flag is off, and shows nothing", async () => {
    const response = await get(closed, "/api/v1/records");

    expect(response.statusCode).toBe(401);
    expect(ProblemSchema.parse(response.json()).code).toBe("UNAUTHENTICATED");
    expect(response.body).not.toContain("ORD-1001");
  });

  it("refuses a hostile cursor with 422, and the database is untouched", async () => {
    const forged = Buffer.from(
      JSON.stringify({ t: "2026-11-03T13:20:00.000000Z", i: "' OR 1=1 --" }),
    ).toString("base64url");

    const response = await get(open, `/api/v1/records?cursor=${forged}`);

    expect(response.statusCode).toBe(422);
    expect((await get(open, "/api/v1/records?limit=100")).json<Page>().items).toHaveLength(29);
  });
});
