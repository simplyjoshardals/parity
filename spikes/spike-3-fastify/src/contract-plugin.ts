// Spike 3E (scenario 6): the contract schemas from @parity/contracts doing the real work in Fastify.
//
// Two routes, both on the Zod type provider, both using schemas imported unchanged from the
// contracts package:
//   POST /api/v1/spike/amounts  body and response are MoneySchema (the "rejects a float" route)
//   GET  /api/v1/spike/records  query is PaginationQuerySchema, response is pageOf(RecordRowSchema)
// The handlers are stubs. What is under test is validation, response stripping and the error shape.

import {
  MoneySchema,
  PaginationQuerySchema,
  ProblemSchema,
  RecordRowSchema,
  pageOf,
  type Money,
  type PaginationQuery,
  type RecordRow,
} from "@parity/contracts";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";

/**
 * MoneySchema is a plain `z.object`, which STRIPS unknown keys. That is right for a response, but a
 * request must reject them, so the route makes it strict. Shared object schemas used as a request
 * body need the same `.strict()` (ADR 0016, 3E).
 */
export const AmountRequestSchema = MoneySchema.strict();

export const RecordPageSchema = pageOf(RecordRowSchema);

/** What a repository might return: the contract row plus a column the API must never expose. */
export type StoredRecord = RecordRow & { readonly rawPayload: string };

export type ContractPluginOptions = {
  readonly rows: readonly StoredRecord[];
  /** Lets a test see exactly what the handler received after validation. */
  readonly onQuery?: (query: PaginationQuery) => void;
};

export const contractPlugin: FastifyPluginAsyncZod<ContractPluginOptions> = async (
  app,
  options,
) => {
  app.post(
    "/api/v1/spike/amounts",
    {
      schema: {
        body: AmountRequestSchema,
        response: { 200: MoneySchema, 422: ProblemSchema },
      },
    },
    async (request) => {
      // A handler that leaks an internal field. The response schema must drop it.
      const stored: Money & { readonly ledgerNote: string } = {
        ...request.body,
        ledgerNote: "internal only",
      };
      return stored;
    },
  );

  app.get(
    "/api/v1/spike/records",
    {
      schema: {
        querystring: PaginationQuerySchema,
        response: { 200: RecordPageSchema, 422: ProblemSchema },
      },
    },
    async (request) => {
      options.onQuery?.(request.query);
      const items = options.rows.slice(0, request.query.limit);
      return { items, nextCursor: items.length < options.rows.length ? "spike-next" : null };
    },
  );
};
