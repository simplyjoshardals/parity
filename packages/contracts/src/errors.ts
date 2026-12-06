import { z } from "zod";

// The error code catalogue of BACKEND_CONTRACT.md section 1.2: every code the API can answer with
// and its HTTP status. The UI branches on `code`, never on the human text. Titles and detail text
// are the API's own wording, so they are not here.
//
// errors.test.ts reads BACKEND_CONTRACT.md and fails if this table and the catalogue disagree,
// in either direction.

export const ERROR_STATUS = {
  UNAUTHENTICATED: 401,
  ACCOUNT_DEACTIVATED: 403,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION_FAILED: 422,
  REASON_REQUIRED: 422,
  VERSION_CONFLICT: 409,
  RECORD_ALREADY_MATCHED: 409,
  RECORD_HAS_ACTIVE_MATCH: 409,
  RECORD_VOIDED: 422,
  LEG_KIND_MISMATCH: 422,
  CURRENCY_MISMATCH: 422,
  RECORD_DUPLICATE: 409,
  DUPLICATE_FILE: 409,
  FILE_TOO_LARGE: 413,
  UNSUPPORTED_FILE_TYPE: 415,
  IMPORT_MAPPING_INVALID: 422,
  EXCEPTION_ALREADY_RESOLVED: 409,
  INVALID_TRANSITION: 422,
  LAST_ADMIN: 409,
  IDEMPOTENCY_KEY_REUSED: 422,
  RATE_LIMITED: 429,
  WEBHOOK_SIGNATURE_INVALID: 401,
  AUDIT_REQUIRED: 500,
  SERVICE_UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

// Object.keys is typed string[]; the table above is the only source, so the cast cannot lie.
export const ErrorCodeSchema = z.enum(Object.keys(ERROR_STATUS) as [ErrorCode, ...ErrorCode[]]);

export const ERROR_CODES: readonly ErrorCode[] = ErrorCodeSchema.options;
