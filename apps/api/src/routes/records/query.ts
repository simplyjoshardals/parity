import { CursorSchema, PaginationQuerySchema } from "@parity/contracts";
import type { RecordPosition } from "@parity/db";
import { z } from "zod";
import { decodeCursor } from "./cursor.js";

// The query string of GET /records. It is the contract's strict pagination query, so unknown
// parameters are refused, with one addition: the cursor is decoded here, so the route receives a
// position and never parses its own input. Only the API knows the cursor's format, which is why
// this is not in packages/contracts (the cursor is opaque to the client).

const PositionSchema = CursorSchema.transform((cursor, context): RecordPosition => {
  const position = decodeCursor(cursor);
  if (position) return position;
  context.addIssue({
    code: "custom",
    message: "Use the cursor from a previous response, or start again without one.",
    params: { fieldCode: "INVALID_CURSOR", problemDetail: "The cursor is not valid." },
  });
  return z.NEVER;
});

export const RecordsQuerySchema = PaginationQuerySchema.extend({
  cursor: PositionSchema.optional(),
});
