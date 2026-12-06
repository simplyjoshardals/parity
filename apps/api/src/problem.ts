import { ERROR_STATUS, type ErrorCode, type FieldError, type Problem } from "@parity/contracts";

// Problem details (RFC 9457) for the API: the shape in BACKEND_CONTRACT.md section 1.1.
// The Problem shape, the codes and their HTTP statuses live in packages/contracts, shared with the
// web app. What stays here is the API's own wording and the code that builds a problem.
// The UI branches on `code` only, never on `detail`.

export type { FieldError, Problem };

export const PROBLEM_CONTENT_TYPE = "application/problem+json";
export const PROBLEM_TYPE_BASE = "https://parity.example/problems";

type ProblemSpec = {
  readonly status: number; // always ERROR_STATUS[code]: never type a number here
  readonly title: string;
  /** Default human text. Fixed on purpose: nothing from an exception ever reaches a response. */
  readonly detail: string;
};

/**
 * The codes this app can produce so far, with their wording. Add an entry when a slice first needs
 * a code; its status always comes from the shared table, so the two can never disagree.
 */
export const PROBLEMS = {
  VALIDATION_FAILED: {
    status: ERROR_STATUS.VALIDATION_FAILED,
    title: "Validation failed",
    detail: "The request did not pass validation.",
  },
  UNAUTHENTICATED: {
    status: ERROR_STATUS.UNAUTHENTICATED,
    title: "Authentication required",
    detail: "Sign in to continue.",
  },
  NOT_FOUND: {
    status: ERROR_STATUS.NOT_FOUND,
    title: "Not found",
    detail: "The requested resource does not exist.",
  },
  FILE_TOO_LARGE: {
    status: ERROR_STATUS.FILE_TOO_LARGE,
    title: "Request too large",
    detail: "The request is larger than this route accepts.",
  },
  UNSUPPORTED_FILE_TYPE: {
    status: ERROR_STATUS.UNSUPPORTED_FILE_TYPE,
    title: "Unsupported content type",
    detail: "This route does not accept that content type.",
  },
  SERVICE_UNAVAILABLE: {
    status: ERROR_STATUS.SERVICE_UNAVAILABLE,
    title: "Service unavailable",
    detail: "The service is not ready to handle requests. Try again shortly.",
  },
  INTERNAL_ERROR: {
    status: ERROR_STATUS.INTERNAL_ERROR,
    title: "Internal error",
    detail: "Something went wrong on our side. Quote the reference if you ask for help.",
  },
} as const satisfies Partial<Record<ErrorCode, ProblemSpec>>;

export type ProblemCode = keyof typeof PROBLEMS;

/** Throw this from a route or a use case to answer with a specific problem. */
export class ProblemError extends Error {
  readonly code: ProblemCode;
  readonly detail: string;
  readonly errors: readonly FieldError[] | undefined;

  constructor(code: ProblemCode, detail?: string, errors?: readonly FieldError[]) {
    const text = detail ?? PROBLEMS[code].detail;
    super(text);
    this.name = "ProblemError";
    this.code = code;
    this.detail = text;
    this.errors = errors;
  }
}

/** RECORD_ALREADY_MATCHED becomes https://parity.example/problems/record-already-matched */
export function problemTypeUri(code: ProblemCode): string {
  return `${PROBLEM_TYPE_BASE}/${code.toLowerCase().replaceAll("_", "-")}`;
}

export function buildProblem(input: {
  readonly code: ProblemCode;
  readonly correlationId: string;
  readonly detail?: string | undefined;
  readonly errors?: readonly FieldError[] | undefined;
}): Problem {
  const spec = PROBLEMS[input.code];
  return {
    type: problemTypeUri(input.code),
    title: spec.title,
    status: spec.status,
    code: input.code,
    detail: input.detail ?? spec.detail,
    correlationId: input.correlationId,
    ...(input.errors && input.errors.length > 0 ? { errors: [...input.errors] } : {}),
  };
}
