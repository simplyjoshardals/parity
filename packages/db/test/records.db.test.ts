import { afterAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../src/client.js";
import { listRecords, type RecordRow } from "../src/records.js";

// Runs the records repository against a REAL database: the scratch database `recon_suite` that
// `pnpm db:suite --build-only` builds and seeds (29 records), connected as the API's own login. That
// login is subject to row-level security, so these tests also prove the API can read what it must.
//
// They skip themselves when SUITE_DATABASE_URL is not set, so plain `pnpm test` needs no database.
// `pnpm test:db` sets it. They only read, or write inside a transaction that is rolled back, so they
// leave the seed exactly as it was and run before the 84 checks without disturbing them.

const url = process.env["SUITE_DATABASE_URL"];
const prisma = url ? createPrismaClient(url) : undefined;
afterAll(async () => {
  await prisma?.$disconnect();
});

function client() {
  if (!prisma) throw new Error("SUITE_DATABASE_URL is not set");
  return prisma;
}

const SEEDED = 29;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

async function walk(limit: number, run: typeof listRecords = listRecords, db = client()) {
  const rows: RecordRow[] = [];
  const sizes: number[] = [];
  let after: Parameters<typeof listRecords>[1]["after"];
  for (let guard = 0; guard < 100; guard += 1) {
    const page = await run(db, { limit, after });
    rows.push(...page.rows);
    sizes.push(page.rows.length);
    if (!page.next) return { rows, sizes };
    after = page.next;
  }
  throw new Error("pagination did not end");
}

describe.skipIf(!url)("listRecords against the seeded scratch database", () => {
  it("returns the 29 seeded records in one page, with no next position", async () => {
    const page = await listRecords(client(), { limit: 100 });

    expect(page.rows).toHaveLength(SEEDED);
    expect(page.next).toBeNull();
  });

  it("orders newest first, then by id", async () => {
    const { rows } = await listRecords(client(), { limit: 100 });

    for (let i = 1; i < rows.length; i += 1) {
      const previous = rows[i - 1] as RecordRow;
      const current = rows[i] as RecordRow;
      const ordered =
        previous.occurredAt > current.occurredAt ||
        (previous.occurredAt === current.occurredAt && previous.id > current.id);
      expect(ordered, `${previous.externalId} should come before ${current.externalId}`).toBe(true);
    }
  });

  it("returns bigint amounts, microsecond timestamps and text dates (no Date, no float)", async () => {
    const { rows } = await listRecords(client(), { limit: 100 });

    for (const row of rows) {
      expect(typeof row.amountMinor).toBe("bigint");
      expect(typeof row.netMinor).toBe("bigint");
      expect(row.occurredAt).toMatch(TIMESTAMP);
      expect(row.valueDate === null || /^\d{4}-\d{2}-\d{2}$/.test(row.valueDate)).toBe(true);
      expect(row.currency).toBe("NGN");
      expect(row.accountName.length).toBeGreaterThan(0);
      expect(row.voided).toBe(false);
    }
  });

  it("reads a known record exactly: ORD-1001 is 500000 kobo at 09:15 UTC (10:15 in Lagos)", async () => {
    const { rows } = await listRecords(client(), { limit: 100 });
    const order = rows.find((row) => row.externalId === "ORD-1001");

    expect(order).toMatchObject({
      kind: "internal_payment",
      amountMinor: 500000n,
      netMinor: 500000n,
      occurredAt: "2026-11-02T09:15:00.000000Z",
    });
  });

  it.each([1, 2, 7, 10, 28, 29, 30, 100])(
    "walks every record exactly once with limit=%i",
    async (limit) => {
      const all = (await listRecords(client(), { limit: 100 })).rows.map((row) => row.id);

      const { rows, sizes } = await walk(limit);

      expect(rows.map((row) => row.id)).toEqual(all);
      expect(new Set(rows.map((row) => row.id)).size).toBe(SEEDED);
      expect(sizes.every((size) => size >= 1)).toBe(true); // never an empty page in the middle or at the end
      expect(sizes.reduce((a, b) => a + b, 0)).toBe(SEEDED);
    },
  );

  it("knows the end exactly: limit 29 has no next, limit 28 has one more row", async () => {
    expect((await listRecords(client(), { limit: 29 })).next).toBeNull();

    const first = await listRecords(client(), { limit: 28 });
    expect(first.next).not.toBeNull();
    const second = await listRecords(client(), { limit: 28, after: first.next ?? undefined });
    expect(second.rows).toHaveLength(1);
    expect(second.next).toBeNull();
  });

  it.each([0, -1, 1.5, Number.NaN, 1001])(
    "refuses limit %s instead of building the query",
    async (limit) => {
      await expect(listRecords(client(), { limit })).rejects.toThrow(RangeError);
    },
  );

  it("treats a position as data: a hostile id is a failed cast, never executed SQL", async () => {
    await expect(
      listRecords(client(), {
        limit: 5,
        after: { occurredAt: "2026-11-03T13:20:00.000000Z", id: "x'; DROP TABLE source_record;--" },
      }),
    ).rejects.toThrow();

    expect((await listRecords(client(), { limit: 100 })).rows).toHaveLength(SEEDED);
  });
});

// ---------------------------------------------------------------------------------------------
// The seed has no ties and no sub-millisecond gaps, so these rows are added INSIDE a transaction
// that is always rolled back. The API's login may insert internal payments, which is all we need.

class Rollback extends Error {}

describe.skipIf(!url)("listRecords with rows that stress the keyset (rolled back)", () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(9000 + n).padStart(12, "0")}`;

  it("orders and pages rows that tie on time or differ by one microsecond", async () => {
    let seen: string[] = [];

    await client()
      .$transaction(async (tx) => {
        const [account] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id FROM source_account WHERE kind = 'internal' LIMIT 1`;
        const accountId = account?.id;
        if (!accountId) throw new Error("the seed has no internal account");

        const fixtures: [number, string][] = [
          [1, "2030-01-01 00:00:00.000001+00"],
          [2, "2030-01-01 00:00:00.000002+00"],
          [3, "2030-01-01 00:00:00.000002+00"], // ties with 2: the larger id comes first
          [4, "2030-01-01 00:00:00.000003+00"],
        ];
        for (const [n, occurredAt] of fixtures) {
          await tx.$executeRaw`
            INSERT INTO source_record (id, account_id, account_kind, kind, direction, external_id,
                                       amount_minor, net_minor, currency, occurred_at, natural_key, origin)
            VALUES (${id(n)}::uuid, ${accountId}::uuid, 'internal'::account_kind,
                    'internal_payment'::record_kind, 'inflow'::money_direction, ${`TEST-${n}`},
                    1000, 1000, 'NGN', ${occurredAt}::timestamptz, ${`test-nk-${n}`}, 'api'::ingestion_origin)`;
        }

        // Page one row at a time from the very top. The four new rows are the newest in the table.
        const { rows } = await walk(1, listRecords, tx as never);
        seen = rows.slice(0, 5).map((row) => row.id);
        expect(rows).toHaveLength(SEEDED + 4);
        expect(new Set(rows.map((row) => row.id)).size).toBe(SEEDED + 4);

        throw new Rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof Rollback)) throw error;
      });

    // Newest first: 4, then the tie 3 before 2 (id descending), then 1, then the seed's newest.
    expect(seen.slice(0, 4)).toEqual([id(4), id(3), id(2), id(1)]);
    expect(seen[4]).not.toMatch(/^00000000-0000-4000-8000-00000000900/);

    // Nothing was kept.
    expect((await listRecords(client(), { limit: 100 })).rows).toHaveLength(SEEDED);
  });

  it("leaves a voided record out of the list", async () => {
    let listed: string[] = [];

    await client()
      .$transaction(async (tx) => {
        const [account] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id FROM source_account WHERE kind = 'internal' LIMIT 1`;
        const accountId = account?.id;
        if (!accountId) throw new Error("the seed has no internal account");

        // The placeholder "user" table (replaced by Better Auth in T1.x) is needed because a void
        // records who did it. If T1.x changes that table, update this fixture with it.
        await tx.$executeRaw`INSERT INTO "user" (id, name, email) VALUES ('test-user', 'Test', 'test@example.invalid')`;
        await tx.$executeRaw`
          INSERT INTO source_record (id, account_id, account_kind, kind, direction, external_id,
                                     amount_minor, net_minor, currency, occurred_at, natural_key, origin)
          VALUES (${id(5)}::uuid, ${accountId}::uuid, 'internal'::account_kind,
                  'internal_payment'::record_kind, 'inflow'::money_direction, 'TEST-5',
                  1000, 1000, 'NGN', '2030-01-02 00:00:00+00'::timestamptz, 'test-nk-5', 'api'::ingestion_origin)`;

        const before = await listRecords(tx as never, { limit: 100 });
        expect(before.rows[0]?.id).toBe(id(5));

        await tx.$executeRaw`
          UPDATE source_record SET voided_at = now(), voided_by_user_id = 'test-user', void_reason = 'test'
           WHERE id = ${id(5)}::uuid`;

        listed = (await listRecords(tx as never, { limit: 100 })).rows.map((row) => row.id);
        throw new Rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof Rollback)) throw error;
      });

    expect(listed).toHaveLength(SEEDED);
    expect(listed).not.toContain(id(5));
  });
});
