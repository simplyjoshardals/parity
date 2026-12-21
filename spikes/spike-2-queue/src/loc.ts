// Spike 2D (T0b.12): a repeatable count of "code we would own", for the outbox-versus-pg-boss
// comparison. A number typed by hand into an ADR cannot be checked; this one can be run again.
//
// What counts: lines that are not blank and not comment-only. A line is comment-only when, once
// trimmed, it starts with `//`, `/*`, `*` or `*/`. That is a rule of thumb, not a parser: a code
// line that starts with `*` would be missed, and prettier never produces one. Lines inside SQL in a
// template string count as code.
//
// Counting is by top-level declaration NAME, so spike scaffolding (negative controls, the 2A and 2B
// instance factory) can be left out explicitly. A declaration starts at a line in column 0 that
// begins with export, function, const, let, class, interface, type or enum, and runs until the next
// line in column 0 that is not a closing bracket. That relies on prettier formatting, which the
// repo enforces. A name that is not found is an error, so a rename cannot quietly drop lines.

const DECLARATION =
  /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\*?|const|let|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/;
const CONTINUATION = /^(?:\s|$|[}\])];?)/;

export function isCodeLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed === "") return false;
  return !(trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*"));
}

export function countCodeLines(source: string): number {
  return source.split(/\r?\n/).filter(isCodeLine).length;
}

export interface DeclarationCount {
  readonly name: string;
  readonly codeLines: number;
}

/** Every top-level declaration of a file, in order, with its code-line count. */
export function listDeclarations(source: string): DeclarationCount[] {
  const found: { name: string; lines: string[] }[] = [];
  let current: { name: string; lines: string[] } | null = null;
  for (const line of source.split(/\r?\n/)) {
    const declared = DECLARATION.exec(line);
    if (declared?.[1] !== undefined) {
      current = { name: declared[1], lines: [line] };
      found.push(current);
    } else if (current !== null && CONTINUATION.test(line)) {
      current.lines.push(line);
    } else {
      // A column-0 comment or statement ends the declaration. A comment above the next declaration
      // is not part of this one.
      current = null;
    }
  }
  return found.map((entry) => ({
    name: entry.name,
    codeLines: entry.lines.filter(isCodeLine).length,
  }));
}

export type CountError = {
  readonly kind: "declaration_not_found";
  readonly names: readonly string[];
};

export type CountResult =
  | { readonly ok: true; readonly total: number; readonly perName: readonly DeclarationCount[] }
  | { readonly ok: false; readonly error: CountError };

/** Sums the code lines of the named declarations. A name that is absent is an error. */
export function countDeclarations(source: string, names: readonly string[]): CountResult {
  const all = listDeclarations(source);
  const missing = names.filter((name) => !all.some((entry) => entry.name === name));
  if (missing.length > 0)
    return { ok: false, error: { kind: "declaration_not_found", names: missing } };

  const perName = names.map((name) => ({
    name,
    codeLines: all
      .filter((entry) => entry.name === name)
      .reduce((sum, entry) => sum + entry.codeLines, 0),
  }));
  return { ok: true, total: perName.reduce((sum, entry) => sum + entry.codeLines, 0), perName };
}
