import { z } from "zod";

// Keyset pagination only (BACKEND_CONTRACT.md section 1): `?limit=50&cursor=<opaque>` in,
// `{ items, nextCursor }` out. No page numbers and no total counts.

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 100;

/** The cursor is opaque to the client. Its encoding, and checking that it decodes, belong to the repository that issues it. */
export const CursorSchema = z.string().min(1).max(512);

// A query string value is always text. Digits only, then convert: `z.coerce.number()` would also
// accept "1e1" and " 7 ".
const LimitSchema = z
  .string()
  .regex(/^\d{1,3}$/, `must be a whole number from 1 to ${MAX_PAGE_LIMIT}`)
  .transform(Number)
  .pipe(z.number().int().min(1).max(MAX_PAGE_LIMIT));

/** Strict: the contract says unknown query parameters are rejected with VALIDATION_FAILED. */
export const PaginationQuerySchema = z.strictObject({
  limit: LimitSchema.default(DEFAULT_PAGE_LIMIT),
  cursor: CursorSchema.optional(),
});

export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;

/** The response envelope for any list. `nextCursor` is null on the last page. */
export function pageOf<Item extends z.ZodType>(item: Item) {
  return z.object({
    items: z.array(item),
    nextCursor: CursorSchema.nullable(),
  });
}

export type Page<Item> = { items: Item[]; nextCursor: string | null };
