import { PaginationQuerySchema } from "@parity/contracts";
import type { ListRecordsInput, ListRecordsResult, RecordPosition } from "@parity/db";
import type { FastifyPluginAsync } from "fastify";
import { fieldErrorsFrom } from "../../field-errors.js";
import type { RequireAccess } from "../../hooks/dev-access.js";
import { ProblemError } from "../../problem.js";
import { decodeCursor, encodeCursor } from "./cursor.js";
import { toRecordRow } from "./map.js";

// GET /api/v1/records (BACKEND_CONTRACT.md section 3.3), the minimal version of T0.8: newest first,
// keyset pagination, no filters and no trail yet. Filters (T2.x) are refused as unknown parameters
// until they exist, because the contract says unknown parameters are rejected.

/** The one thing this route needs from the database. server.ts supplies the real one. */
export type RecordsRepository = {
  readonly list: (input: ListRecordsInput) => Promise<ListRecordsResult>;
};

export type RecordsRoutesOptions = {
  readonly repository: RecordsRepository;
  readonly requireAccess: RequireAccess;
};

export const recordsRoutes: FastifyPluginAsync<RecordsRoutesOptions> = async (app, options) => {
  app.get("/records", { preHandler: options.requireAccess }, async (request) => {
    // 1. The query string is external input: validate it before anything uses it.
    const query = PaginationQuerySchema.safeParse(request.query);
    if (!query.success) {
      throw new ProblemError(
        "VALIDATION_FAILED",
        "The query string did not pass validation.",
        fieldErrorsFrom(query.error, "query"),
      );
    }

    // 2. So is the cursor: it came from the caller, however opaque it looks.
    let after: RecordPosition | undefined;
    if (query.data.cursor !== undefined) {
      const position = decodeCursor(query.data.cursor);
      if (!position) {
        throw new ProblemError("VALIDATION_FAILED", "The cursor is not valid.", [
          {
            path: "cursor",
            code: "INVALID_CURSOR",
            message: "Use the cursor from a previous response, or start again without one.",
          },
        ]);
      }
      after = position;
    }

    const page = await options.repository.list({ limit: query.data.limit, after });

    return {
      items: page.rows.map(toRecordRow),
      nextCursor: page.next ? encodeCursor(page.next) : null,
    };
  });
};
