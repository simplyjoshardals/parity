import { ProblemSchema, type ErrorCode, type FieldError } from "@parity/contracts";

/**
 * What went wrong, so the UI can tell failures apart:
 * - `problem`: the API answered with a problem body. `code` says which; branch on it.
 * - `http`: an error status without a usable problem body (a proxy page, a code newer than this build).
 * - `network`: no complete response arrived.
 * - `timeout`: the request took too long. For a change, this does NOT mean nothing happened.
 * - `invalid_response`: a success status whose body is not what the contract says.
 */
export type ApiErrorKind = "problem" | "http" | "network" | "timeout" | "invalid_response";

type ApiErrorInit = {
  readonly kind: ApiErrorKind;
  readonly message: string;
  readonly code?: ErrorCode;
  readonly status?: number | null;
  readonly correlationId?: string | null;
  readonly errors?: readonly FieldError[];
  readonly current?: unknown;
  readonly cause?: unknown;
};

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  /** Set only when `kind` is `problem`. */
  readonly code: ErrorCode | null;
  readonly status: number | null;
  /** The reference to show in an error state. */
  readonly correlationId: string | null;
  readonly errors: readonly FieldError[];
  /** The latest copy of the resource on VERSION_CONFLICT. Not validated: parse before use. */
  readonly current: unknown;

  constructor(init: ApiErrorInit) {
    super(init.message, { cause: init.cause });
    this.name = "ApiError";
    this.kind = init.kind;
    this.code = init.code ?? null;
    this.status = init.status ?? null;
    this.correlationId = init.correlationId ?? null;
    this.errors = init.errors ?? [];
    this.current = init.current ?? null;
  }
}

/**
 * Turns an error response into an ApiError. Never throws: the body is external input, and failing
 * while handling a failure would hide the first one (ADR 0007). Checked in every environment.
 */
export function errorFromResponse(
  status: number,
  body: string,
  correlationId: string | null,
): ApiError {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    json = undefined;
  }

  const problem = ProblemSchema.safeParse(json);
  if (!problem.success) {
    return new ApiError({
      kind: "http",
      message: `The API answered ${status} without a readable problem body.`,
      status,
      correlationId,
    });
  }

  const { code, detail, errors, current } = problem.data;
  return new ApiError({
    kind: "problem",
    message: detail || code,
    code,
    status,
    correlationId: problem.data.correlationId,
    ...(errors && { errors }),
    current,
  });
}
