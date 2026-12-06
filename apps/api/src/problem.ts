// Problem details (RFC 9457) for the API: the shape in BACKEND_CONTRACT.md section 1.1 and the
// codes of section 1.2 that this app can produce so far. Pure code: no Fastify, no I/O.
//
// T0.7 moves the Problem shape and the code constants into packages/contracts, and this file then
// imports them from there. The UI branches on `code` only, never on `detail`.

export const PROBLEM_CONTENT_TYPE = "application/problem+json";
export const PROBLEM_TYPE_BASE = "https://parity.example/problems";

type ProblemSpec = {
  readonly status: number;
  readonly title: string;
  /** Default human text. Fixed on purpose: nothing from an exception ever reaches a response. */
  readonly detail: string;
};

/** Codes from BACKEND_CONTRACT.md section 1.2. A test checks status and presence against the doc. */
export const PROBLEMS = {
  VALIDATION_FAILED: {
    status: 422,
    title: "Validation failed",
    detail: "The request did not pass validation.",
  },
  NOT_FOUND: {
    status: 404,
    title: "Not found",
    detail: "The requested resource does not exist.",
  },
  FILE_TOO_LARGE: {
    status: 413,
    title: "Request too large",
    detail: "The request is larger than this route accepts.",
  },
  UNSUPPORTED_FILE_TYPE: {
    status: 415,
    title: "Unsupported content type",
    detail: "This route does not accept that content type.",
  },
  SERVICE_UNAVAILABLE: {
    status: 503,
    title: "Service unavailable",
    detail: "The service is not ready to handle requests. Try again shortly.",
  },
  INTERNAL_ERROR: {
    status: 500,
    title: "Internal error",
    detail: "Something went wrong on our side. Quote the reference if you ask for help.",
  },
} as const satisfies Record<string, ProblemSpec>;

export type ProblemCode = keyof typeof PROBLEMS;

export type FieldError = {
  /** Where the problem is, in the contract's notation: `items[1].recordId`. */
  readonly path: string;
  readonly code: string;
  readonly message: string;
};

export type Problem = {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly code: ProblemCode;
  readonly detail: string;
  readonly correlationId: string;
  /** Present for validation failures and other field-level problems. */
  readonly errors?: readonly FieldError[];
};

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
    ...(input.errors && input.errors.length > 0 ? { errors: input.errors } : {}),
  };
}
