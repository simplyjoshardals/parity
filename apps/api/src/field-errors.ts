import type { FieldError } from "./problem.js";

// Turns a failed Zod parse into the `errors[]` of a problem, in the contract's notation
// (`items[1].recordId`). It reads the issues structurally, so this file does not import Zod.
// Adopting the Fastify type provider (proved in T0b.5, ADR 0016 part 3E; done in T0b.15) replaces the
// hand-called parse. The provider's errors have a different shape, so this file's input changes then; the
// notation it produces does not.

type IssueLike = {
  readonly path: readonly PropertyKey[];
  readonly code: string;
  readonly message: string;
  readonly keys?: readonly string[];
};

export type ParseFailureLike = { readonly issues: readonly IssueLike[] };

const MAX_FIELD_ERRORS = 50;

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
      code: issue.code.toUpperCase(),
      message: issue.message,
    });
  }
  return errors.slice(0, MAX_FIELD_ERRORS);
}
