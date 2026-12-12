// Spike 3C (T0b.3): "how the body reaches auth.handler after Fastify parsed it". Fastify has already
// consumed the request stream and parsed the JSON, so the bridge builds the Fetch body with
// JSON.stringify(request.body). These tests pin what that changes and what it does not, with no
// database: the question is about bytes, not about Better Auth. The end-to-end half is in
// auth.body.db.test.ts.
import Fastify, { type FastifyInstance } from "fastify";
import { isDeepStrictEqual } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { toFetchRequest } from "../src/fetch-bridge.js";

const ORIGIN = "http://localhost:4000";

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** Sends `raw` as an application/json body and returns the text the Fetch request carries. */
async function bytesAfterBridge(raw: string): Promise<string> {
  app = Fastify();
  app.post("/api/auth/*", async (request) => {
    const fetchRequest = toFetchRequest(request, ORIGIN);
    return { text: await fetchRequest.text() };
  });
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/x",
    headers: { "content-type": "application/json" },
    payload: raw,
  });
  expect(response.statusCode).toBe(200);
  return response.json<{ text: string }>().text;
}

type Case = {
  readonly name: string;
  readonly raw: string;
  /** Is the text Better Auth receives byte for byte what the caller sent? */
  readonly sameBytes: boolean;
  /** Does JSON.parse give the same value on both texts (what Better Auth's own parser would see)? */
  readonly sameValue: boolean;
};

const CASES: readonly Case[] = [
  { name: "compact, already canonical", raw: '{"a":1,"b":"x"}', sameBytes: true, sameValue: true },
  { name: "extra whitespace", raw: '{ "a" : 1 ,\n "b" : "x" }', sameBytes: false, sameValue: true },
  { name: "key order is kept", raw: '{"b":1,"a":2}', sameBytes: true, sameValue: true },
  {
    name: "a \\u escape becomes the character",
    raw: '{"a":"\\u00e9"}',
    sameBytes: false,
    sameValue: true,
  },
  {
    name: "duplicate keys: the last one wins, as in Better Auth's own parse",
    raw: '{"a":1,"a":2}',
    sameBytes: false,
    sameValue: true,
  },
  {
    name: "an integer past 2^53 is already rounded by the first parse",
    raw: '{"a":12345678901234567890}',
    sameBytes: false,
    sameValue: true,
  },
  { name: "1.50 is written 1.5", raw: '{"a":1.50}', sameBytes: false, sameValue: true },
  { name: "negative zero loses its sign", raw: '{"a":-0}', sameBytes: false, sameValue: false },
  {
    name: "a number that overflows becomes null",
    raw: '{"a":1e400}',
    sameBytes: false,
    sameValue: false,
  },
];

describe("what JSON.stringify(request.body) does to the bytes Better Auth receives", () => {
  it.each(CASES)("$name", async ({ raw, sameBytes, sameValue }) => {
    const after = await bytesAfterBridge(raw);
    expect(after === raw).toBe(sameBytes);
    expect(isDeepStrictEqual(JSON.parse(raw), JSON.parse(after))).toBe(sameValue);
  });

  it("the two value changes are limited to numbers no auth field accepts", () => {
    // The only fields Better Auth reads from the endpoints in use are strings and booleans
    // (email, password, name, rememberMe). A string is never rewritten (above), so neither change
    // can reach a value that matters. It would matter for an endpoint that takes numbers.
    expect(CASES.filter((c) => !c.sameValue).map((c) => c.name)).toEqual([
      "negative zero loses its sign",
      "a number that overflows becomes null",
    ]);
  });
});
