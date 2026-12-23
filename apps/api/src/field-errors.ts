// Turns Zod issues into the `errors[]` of a problem, in the contract's notation
// (`items[1].recordId`). It reads the issues structurally, so this file does not import Zod.
// plugins/errors.ts builds them from the Fastify type provider's validation errors.

import type { FieldError } from "./problem.js";

export type IssueLike = {
  readonly path: readonly PropertyKey[];
  readonly code: string;
  readonly message: string;
  readonly keys?: readonly string[];
  /** Set by a custom check that has its own field code, such as INVALID_CURSOR. */
  readonly fieldCode?: string;
};

export type ParseFailureLike = { readonly issues: readonly IssueLike[] };

const MAX_FIELD_ERRORS = 50;

/**
 * Zod has no "required" code: a missing value is `invalid_type` with a message ending "received
 * undefined". BACKEND_CONTRACT.md 1.1 names REQUIRED for it (ADR 0016, part 3E). This reads Zod's
 * wording, which is why Zod is pinned exactly and a route test fails if it changes.
 */
const MISSING_VALUE = /received undefined$/;

function codeOf(issue: IssueLike): string {
  if (issue.fieldCode !== undefined) return issue.fieldCode;
  if (issue.code === "invalid_type" && MISSING_VALUE.test(issue.message)) return "REQUIRED";
  return issue.code.toUpperCase();
}

function pathOf(segments: readonly PropertyKey[], fallback: string): string {
  let path = "";
  for (const segment of segments) {
    if (typeof segment === "number") path += `[${segment}]`;
    else if (typeof segment === "string") path += path === "" ? segment : `.${segment}`;
  }
  return path === "" ? fallback : path;
}

/** `where` names what was parsed when an issue has no path of its own: "query", "body". */
export function fieldErrorsFrom(failure: ParseFailureLike, where: string): FieldError[] {
  const errors: FieldError[] = [];
  for (const issue of failure.issues) {
    if (issue.code === "unrecognized_keys" && issue.keys) {
      // One error per unknown name, so the caller sees exactly which parameter was refused.
      for (const key of issue.keys) {
        errors.push({
          path: pathOf([...issue.path, key], where),
          code: "UNKNOWN_PARAMETER",
          message: "This parameter is not accepted here.",
        });
      }
      continue;
    }
    errors.push({
      path: pathOf(issue.path, where),
      code: codeOf(issue),
      message: issue.message,
    });
  }
  return errors.slice(0, MAX_FIELD_ERRORS);
}
