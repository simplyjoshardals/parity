import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ERROR_CODES, ERROR_STATUS, ErrorCodeSchema } from "../src/index.js";

// The catalogue in BACKEND_CONTRACT.md and the table in src/errors.ts must say the same thing.
// This reads the document, so a code added to one and not the other fails here.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const contract = readFileSync(path.join(repoRoot, "/docs/BACKEND_CONTRACT.md"), "utf8");

function catalogue(): Map<string, number> {
  const start = contract.indexOf("### 1.2 Error code catalogue");
  const end = contract.indexOf("\n## ", start);
  const section = contract.slice(start, end);
  const rows = [...section.matchAll(/^\| `([A-Z_]+)` \| (\d{3}) \|/gm)];
  return new Map(rows.map((row) => [row[1] ?? "", Number(row[2])]));
}

describe("error codes against BACKEND_CONTRACT.md section 1.2", () => {
  const documented = catalogue();

  it("finds the catalogue in the document", () => {
    expect(documented.size).toBeGreaterThan(20);
  });

  it.each(ERROR_CODES)("%s is documented with the same HTTP status", (code) => {
    expect(documented.get(code), `${code} is missing from the catalogue`).toBe(ERROR_STATUS[code]);
  });

  it("has no documented code that the table lacks", () => {
    const missing = [...documented.keys()].filter((code) => !(code in ERROR_STATUS));
    expect(missing).toEqual([]);
  });
});

describe("the error code table", () => {
  it("uses only client and server error statuses", () => {
    for (const code of ERROR_CODES) {
      expect(ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
      expect(ERROR_STATUS[code]).toBeLessThanOrEqual(599);
    }
  });

  it("accepts a known code and rejects an unknown one, a wrong case and a non-string", () => {
    expect(ErrorCodeSchema.safeParse("NOT_FOUND").success).toBe(true);
    expect(ErrorCodeSchema.safeParse("NO_SUCH_CODE").success).toBe(false);
    expect(ErrorCodeSchema.safeParse("not_found").success).toBe(false);
    expect(ErrorCodeSchema.safeParse(404).success).toBe(false);
  });
});
