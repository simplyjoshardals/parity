import { describe, expect, it } from "vitest";
import { pingDatabase } from "../src/ping.js";

// pingDatabase only needs something with a $queryRaw tag function, so a fake stands in for Prisma.
// The real round trip is exercised by `pnpm db:check` and by the API's /readyz.

function fakeClient(outcome: "resolves" | Error) {
  const queries: string[] = [];
  const client = {
    $queryRaw: (strings: TemplateStringsArray): Promise<never[]> => {
      queries.push(strings.join(""));
      return outcome === "resolves" ? Promise.resolve([]) : Promise.reject(outcome);
    },
  } as unknown as Parameters<typeof pingDatabase>[0];
  return { client, queries };
}

describe("pingDatabase", () => {
  it("runs one trivial query and resolves when the database answers", async () => {
    const { client, queries } = fakeClient("resolves");

    await expect(pingDatabase(client)).resolves.toBeUndefined();
    expect(queries).toEqual(["SELECT 1"]);
  });

  it("rejects with the driver's own error, so callers can classify it", async () => {
    const failure = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    const { client } = fakeClient(failure);

    await expect(pingDatabase(client)).rejects.toBe(failure);
  });
});
