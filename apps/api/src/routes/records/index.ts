import { pageOf, RecordRowSchema } from "@parity/contracts";
import type { ListRecordsInput, ListRecordsResult } from "@parity/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { RequireAccess } from "../../hooks/dev-access.js";
import { encodeCursor } from "./cursor.js";
import { toRecordRow } from "./map.js";
import { RecordsQuerySchema } from "./query.js";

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

export const recordsRoutes: FastifyPluginAsyncZod<RecordsRoutesOptions> = async (app, options) => {
  app.get(
    "/records",
    {
      onRequest: options.requireAccess,
      schema: {
        querystring: RecordsQuerySchema,
        response: { 200: pageOf(RecordRowSchema) },
      },
    },
    async (request) => {
      // Already validated, and the cursor already decoded (query.ts).
      const { limit, cursor: after } = request.query;
      const page = await options.repository.list({ limit, after });

      return {
        items: page.rows.map(toRecordRow),
        nextCursor: page.next ? encodeCursor(page.next) : null,
      };
    },
  );
};
