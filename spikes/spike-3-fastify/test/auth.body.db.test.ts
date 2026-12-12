// Spike 3C (T0b.3): "how the body reaches auth.handler after Fastify parsed it", end to end. Fastify
// parses first, so some bodies never reach Better Auth at all: those answers come from Fastify, in
// Fastify's shape, not Better Auth's and not problem+json (T0b.5 and T1.3 map them). What does reach
// it is re-serialised (body-reserialisation.test.ts says exactly how). Real Postgres; skips itself
// unless SPIKE_3_DATABASE_URL is set.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuth } from "../src/auth.js";
import { authPlugin } from "../src/auth-plugin.js";
import { createSpikePrismaClient, type PrismaClient } from "../src/db.js";
import { emptyAuthTables, readSpikeDatabaseUrl, rebuildAuthTables } from "./db-setup.js";

const databaseUrl = readSpikeDatabaseUrl();
const ORIGIN = "http://localhost:4000";
const USER = { name: "Ada Analyst", email: "ada@example.com", password: "correct horse battery" };
const JSON_HEADERS = { "content-type": "application/json" };

type Case = {
  readonly name: string;
  readonly headers: Record<string, string>;
  /** Sent as the raw body. `undefined` sends none. */
  readonly raw: string | undefined;
  readonly status: number;
  /** Where the answer comes from, so a reader can see which layer refused. */
  readonly from: "better-auth" | "fastify";
  readonly code?: string;
};

const GOOD = '{"email":"ada@example.com","password":"correct horse battery"}';

const CASES: readonly Case[] = [
  { name: "a plain JSON body", headers: JSON_HEADERS, raw: GOOD, status: 200, from: "better-auth" },
  {
    name: "the same body with other key order and spacing",
    headers: JSON_HEADERS,
    raw: '{ "password" : "correct horse battery",\n "email" : "ada@example.com" }',
    status: 200,
    from: "better-auth",
  },
  {
    name: "an email written with a \\u escape",
    headers: JSON_HEADERS,
    raw: '{"email":"\\u0061da@example.com","password":"correct horse battery"}',
    status: 200,
    from: "better-auth",
  },
  {
    name: "duplicate keys: the last one wins, in the parse and in what Better Auth reads",
    headers: JSON_HEADERS,
    raw: '{"email":"nobody@example.com","email":"ada@example.com","password":"correct horse battery"}',
    status: 200,
    from: "better-auth",
  },
  {
    name: "a number where a string belongs",
    headers: JSON_HEADERS,
    raw: '{"email":"ada@example.com","password":12345678901234567890}',
    status: 400,
    from: "better-auth",
    code: "VALIDATION_ERROR",
  },
  {
    name: "a JSON array",
    headers: JSON_HEADERS,
    raw: "[1,2]",
    status: 400,
    from: "better-auth",
    code: "VALIDATION_ERROR",
  },
  {
    name: "JSON null",
    headers: JSON_HEADERS,
    raw: "null",
    status: 400,
    from: "better-auth",
    code: "VALIDATION_ERROR",
  },
  {
    name: "a JSON string",
    headers: JSON_HEADERS,
    raw: '"abc"',
    status: 400,
    from: "better-auth",
    code: "VALIDATION_ERROR",
  },
  {
    name: "no body and no content type",
    headers: {},
    raw: undefined,
    status: 400,
    from: "better-auth",
    code: "VALIDATION_ERROR",
  },
  {
    name: "text/plain (Fastify's default parser accepts it, Better Auth refuses the type)",
    headers: { "content-type": "text/plain" },
    raw: GOOD,
    status: 415,
    from: "better-auth",
    code: "UNSUPPORTED_MEDIA_TYPE",
  },
  {
    name: "an empty body that claims to be JSON",
    headers: JSON_HEADERS,
    raw: "",
    status: 400,
    from: "fastify",
    code: "FST_ERR_CTP_EMPTY_JSON_BODY",
  },
  {
    name: "invalid JSON",
    headers: JSON_HEADERS,
    raw: "{not json",
    status: 400,
    from: "fastify",
    code: "FST_ERR_CTP_INVALID_JSON_BODY",
  },
  {
    name: "a __proto__ key (Fastify's prototype-poisoning guard)",
    headers: JSON_HEADERS,
    raw: '{"email":"ada@example.com","password":"correct horse battery","__proto__":{"x":1}}',
    status: 400,
    from: "fastify",
    code: "FST_ERR_CTP_INVALID_JSON_BODY",
  },
  {
    name: "a form-encoded body (Better Auth would take it, Fastify has no parser for it)",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    raw: "email=ada%40example.com&password=x",
    status: 415,
    from: "fastify",
    code: "FST_ERR_CTP_INVALID_MEDIA_TYPE",
  },
  {
    name: "a body over Fastify's default 1 MiB limit",
    headers: JSON_HEADERS,
    raw: JSON.stringify({ email: "ada@example.com", password: "x".repeat(1_100_000) }),
    status: 413,
    from: "fastify",
    code: "FST_ERR_CTP_BODY_TOO_LARGE",
  },
];

describe.skipIf(databaseUrl === undefined)("bodies through the catch-all to Better Auth", () => {
  let prisma: PrismaClient;
  let app: FastifyInstance | undefined;

  beforeAll(async () => {
    prisma = createSpikePrismaClient(databaseUrl ?? "");
    await rebuildAuthTables(prisma);
    await emptyAuthTables(prisma);
    const auth = createAuth({
      prisma,
      secret: "spike-3c-test-secret-0123456789-abcdef",
      baseURL: ORIGIN,
    });
    app = Fastify();
    await app.register(authPlugin, { auth, baseURL: ORIGIN, rateLimit: false });
    await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: USER,
    });
  });
  afterAll(async () => {
    await app?.close();
    await prisma.$disconnect();
  });

  it.each(CASES)("$name -> $status from $from", async ({ headers, raw, status, from, code }) => {
    if (!app) throw new Error("the app is built in beforeAll");
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: ORIGIN, ...headers },
      ...(raw !== undefined ? { payload: raw } : {}),
    });
    expect(response.statusCode).toBe(status);
    const body = response.json<Record<string, unknown>>();
    if (code !== undefined) expect(body["code"]).toBe(code);
    // Fastify's own errors carry statusCode and error; Better Auth's carry message and code, or the user.
    if (from === "fastify") expect(body).toHaveProperty("statusCode", status);
    if (from === "better-auth") expect(body).not.toHaveProperty("statusCode");
    if (status === 200) expect(body).toHaveProperty("token");
  });
});
