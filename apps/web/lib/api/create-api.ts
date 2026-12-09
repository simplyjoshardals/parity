import { pageOf, RecordRowSchema } from "@parity/contracts";
import type { Fetcher } from "./fetcher";

// One method per endpoint of BACKEND_CONTRACT.md, added when the API has the endpoint.

// Rows without a trail until T2.x (ADR 0008).
const RecordsPageSchema = pageOf(RecordRowSchema);

export type RecordsListQuery = {
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
};

export function createApi(fetcher: Fetcher) {
  return {
    records: {
      list: (query: RecordsListQuery = {}, options: { readonly signal?: AbortSignal } = {}) =>
        fetcher("/records", {
          // Named one by one: the API rejects unknown parameters.
          query: { limit: query.limit, cursor: query.cursor },
          schema: RecordsPageSchema,
          signal: options.signal,
        }),
    },
  };
}

export type Api = ReturnType<typeof createApi>;
