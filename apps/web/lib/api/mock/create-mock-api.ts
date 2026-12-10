import {
  ERROR_STATUS,
  IdSchema,
  PaginationQuerySchema,
  type ErrorCode,
  type FieldError,
  type Page,
  type RecordRow,
} from "@parity/contracts";
import { z } from "zod";
import { ApiError, errorFromResponse } from "../errors";
import type { Api, RecordsListQuery } from "../create-api";
import type { MockScenario } from "../mode";
import { SEED_RECORDS } from "./seed-records";

// The mock implementation of `Api` (T0.14, ADR 0014). It answers the way GET /records does:
// the same page shape, the same ordering, the same problem bodies. Swapping it for the real client
// is `serverApi()` choosing one or the other, so no page or component knows which it has.

/** Long enough to see the loading skeleton, and well inside the fetcher's 10 second timeout. */
export const SLOW_DELAY_MS = 3_000;
/** "mock" in hex, so it passes the contract's correlation id pattern. */
export const MOCK_CORRELATION_ID = "c-6d6f636b";

const PROBLEM_BASE = "https://parity.example/problems";

function problem(
  code: ErrorCode,
  title: string,
  detail: string,
  errors?: readonly FieldError[],
): ApiError {
  const status = ERROR_STATUS[code];
  const body = {
    type: `${PROBLEM_BASE}/${code.toLowerCase().replaceAll("_", "-")}`,
    title,
    status,
    code,
    detail,
    correlationId: MOCK_CORRELATION_ID,
    ...(errors && { errors }),
  };
  // Through the real mapping, so the UI gets exactly the ApiError it would get from the API.
  return errorFromResponse(status, JSON.stringify(body), MOCK_CORRELATION_ID);
}

// Newest first, ties broken by id (BACKEND_CONTRACT.md 3.3). Voided records are never listed.
// The timestamps are ISO strings of one fixed width, so plain string comparison orders them.
function newestFirst(a: RecordRow, b: RecordRow): number {
  if (a.occurredAt !== b.occurredAt) return a.occurredAt < b.occurredAt ? 1 : -1;
  return a.id < b.id ? 1 : -1;
}

const NEWEST_FIRST: readonly RecordRow[] = SEED_RECORDS.filter((record) => !record.voided).toSorted(
  newestFirst,
);

// The cursor is opaque to the client. Here it is the last row's sort key, as base64url JSON.
const CursorKeySchema = z.object({ occurredAt: z.iso.datetime(), id: IdSchema });
type CursorKey = z.infer<typeof CursorKeySchema>;

const encodeCursor = (key: CursorKey): string =>
  Buffer.from(JSON.stringify(key)).toString("base64url");

function decodeCursor(cursor: string): CursorKey | null {
  try {
    const parsed = CursorKeySchema.safeParse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const isAfter = (record: RecordRow, key: CursorKey): boolean =>
  record.occurredAt < key.occurredAt ||
  (record.occurredAt === key.occurredAt && record.id < key.id);

/** Validates like the API does: a bad limit or cursor is VALIDATION_FAILED with a field error. */
function parsePage(query: RecordsListQuery): { limit: number; after: CursorKey | null } {
  const parsed = PaginationQuerySchema.safeParse({
    limit: query.limit === undefined ? undefined : String(query.limit),
    cursor: query.cursor,
  });
  if (!parsed.success) {
    throw problem(
      "VALIDATION_FAILED",
      "Validation failed",
      "One or more query parameters are not valid.",
      parsed.error.issues.map((issue) => ({
        path: issue.path.join("."),
        code: issue.code.toUpperCase(),
        message: issue.message,
      })),
    );
  }

  const { limit, cursor } = parsed.data;
  if (cursor === undefined) return { limit, after: null };
  const after = decodeCursor(cursor);
  if (!after) {
    throw problem("VALIDATION_FAILED", "Validation failed", "The cursor is not valid.", [
      { path: "cursor", code: "INVALID_CURSOR", message: "The cursor is not one this API issued." },
    ]);
  }
  return { limit, after };
}

function listSeed(limit: number, after: CursorKey | null): Page<RecordRow> {
  const remaining = after ? NEWEST_FIRST.filter((record) => isAfter(record, after)) : NEWEST_FIRST;
  const items = remaining.slice(0, limit);
  const last = items.at(-1);
  const nextCursor =
    remaining.length > limit && last
      ? encodeCursor({ occurredAt: last.occurredAt, id: last.id })
      : null;
  // A copy, like a response parsed from JSON: a caller that changes it cannot change the fixture.
  return structuredClone({ items, nextCursor });
}

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function createMockApi(
  scenario: MockScenario,
  options: { readonly delayMs?: number } = {},
): Api {
  const delayMs = options.delayMs ?? SLOW_DELAY_MS;

  return {
    records: {
      list: async (query = {}, { signal } = {}) => {
        // Validation comes first in every scenario, as it does in the API.
        const { limit, after } = parsePage(query);

        switch (scenario) {
          case "error":
            throw problem(
              "INTERNAL_ERROR",
              "Internal error",
              "Something went wrong on our side. Nothing was changed.",
            );
          case "empty":
            return { items: [], nextCursor: null };
          case "slow":
            await wait(delayMs, signal);
            return listSeed(limit, after);
          case "ok":
            return listSeed(limit, after);
        }
      },
    },
  };
}
