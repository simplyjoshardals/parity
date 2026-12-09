import type { ErrorCode, RecordRow } from "@parity/contracts";
import type { Api } from "../api/create-api";
import { ApiError, type ApiErrorKind } from "../api/errors";

// What the records screen needs from a load, as plain data. It is the one shape the page, the
// view, the tests and the /dev/states page all share.

export type RecordsFailure = {
  readonly kind: ApiErrorKind;
  readonly code: ErrorCode | null;
  readonly correlationId: string | null;
};

export type RecordsOk = {
  readonly status: "ok";
  readonly items: readonly RecordRow[];
  readonly hasMore: boolean;
};
export type RecordsFailed = { readonly status: "failed"; readonly failure: RecordsFailure };
export type RecordsLoad = RecordsOk | RecordsFailed;

/** An ApiError becomes data here, because a production build drops its fields at error.tsx. */
export async function loadRecords(api: Api): Promise<RecordsLoad> {
  try {
    const page = await api.records.list();
    return { status: "ok", items: page.items, hasMore: page.nextCursor !== null };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return {
      status: "failed",
      failure: { kind: error.kind, code: error.code, correlationId: error.correlationId },
    };
  }
}
