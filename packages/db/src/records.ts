import { Prisma } from "./generated/prisma/client.js";
import type { record_kind } from "./generated/prisma/enums.js";
import type { PrismaClient } from "./client.js";

// The records repository: every query that reads source_record lives here, and nothing outside this
// package writes SQL against it (ARCHITECTURE.md section 7).
//
// Lists are ordered newest first and paged by KEYSET: "the rows after this position", never "page 3".
// The position is (occurred_at, id). The id breaks ties, so the order is total and no row can fall
// between two pages or appear on both.
//
// occurred_at is stored with microsecond precision, but a JavaScript Date keeps only milliseconds.
// A position built from a Date would round, and rows that differ only below a millisecond could be
// repeated or skipped. So timestamps stay TEXT with six decimals from the database to the cursor and
// back: the database formats them, the database compares them, and JavaScript never parses them.

/** One record as stored. Amounts are bigint kobo: turning them into strings is the API's job. */
export type RecordRow = {
  readonly id: string;
  readonly kind: record_kind;
  readonly accountId: string;
  readonly accountName: string;
  readonly reference: string | null;
  readonly externalId: string;
  readonly amountMinor: bigint;
  readonly netMinor: bigint;
  readonly currency: string;
  /** UTC, always `YYYY-MM-DDTHH:MM:SS.ffffffZ` (six decimals, microseconds). */
  readonly occurredAt: string;
  /** `YYYY-MM-DD` or null. A date has no time zone, so it is never a Date object. */
  readonly valueDate: string | null;
  readonly voided: boolean;
};

/** Where a list resumes. Both parts come from a row this repository returned. */
export type RecordPosition = {
  readonly occurredAt: string;
  readonly id: string;
};

export type ListRecordsInput = {
  readonly limit: number;
  /** Rows strictly after this position in the list's order. Omit for the first page. */
  readonly after?: RecordPosition | undefined;
};

export type ListRecordsResult = {
  readonly rows: readonly RecordRow[];
  /** The position to continue from, or null when there are no more rows. */
  readonly next: RecordPosition | null;
};

/** A sanity bound only. The API's contract caps a page at 100. */
const MAX_LIMIT = 1000;

/** What the query returns before the camelCase mapping. */
type RawRecord = {
  id: string;
  kind: record_kind;
  account_id: string;
  account_name: string;
  reference: string | null;
  external_id: string;
  amount_minor: bigint;
  net_minor: bigint;
  currency: string;
  occurred_at: string;
  value_date: string | null;
  voided: boolean;
};

/**
 * Newest first, voided records left out (the contract's default). Pass a transaction client to run
 * inside a transaction.
 */
export async function listRecords(
  client: Pick<PrismaClient, "$queryRaw">,
  input: ListRecordsInput,
): Promise<ListRecordsResult> {
  const { limit, after } = input;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new RangeError(`limit must be a whole number from 1 to ${MAX_LIMIT}`);
  }

  // Row comparison: Postgres compares (occurred_at, id) as a pair, which is exactly the keyset rule.
  // Every value is a bound parameter. Nothing is concatenated into the SQL text.
  const afterClause = after
    ? Prisma.sql`AND (r.occurred_at, r.id) < (${after.occurredAt}::timestamptz, ${after.id}::uuid)`
    : Prisma.empty;

  // One extra row tells us whether another page exists, without a count and without an empty last page.
  const fetched = await client.$queryRaw<RawRecord[]>`
    SELECT r.id::text                                   AS id,
           r.kind::text                                 AS kind,
           r.account_id::text                           AS account_id,
           a.name                                       AS account_name,
           r.reference                                  AS reference,
           r.external_id                                AS external_id,
           r.amount_minor                               AS amount_minor,
           r.net_minor                                  AS net_minor,
           r.currency                                   AS currency,
           to_char(r.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
           to_char(r.value_date, 'YYYY-MM-DD')          AS value_date,
           (r.voided_at IS NOT NULL)                    AS voided
      FROM source_record r
      JOIN source_account a ON a.id = r.account_id
     WHERE r.voided_at IS NULL
       ${afterClause}
     ORDER BY r.occurred_at DESC, r.id DESC
     LIMIT ${limit + 1}`;

  const hasMore = fetched.length > limit;
  const page = hasMore ? fetched.slice(0, limit) : fetched;

  const rows = page.map((raw): RecordRow => ({
    id: raw.id,
    kind: raw.kind,
    accountId: raw.account_id,
    accountName: raw.account_name,
    reference: raw.reference,
    externalId: raw.external_id,
    amountMinor: raw.amount_minor,
    netMinor: raw.net_minor,
    currency: raw.currency,
    occurredAt: raw.occurred_at,
    valueDate: raw.value_date,
    voided: raw.voided,
  }));

  const last = rows[rows.length - 1];
  return {
    rows,
    next: hasMore && last ? { occurredAt: last.occurredAt, id: last.id } : null,
  };
}
