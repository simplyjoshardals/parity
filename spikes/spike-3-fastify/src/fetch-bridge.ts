// Spike 3B (T0b.2): the two conversions between Fastify and Better Auth's Fetch API handler.
// Better Auth takes a Fetch `Request` and returns a Fetch `Response`; Fastify has its own request
// and reply. Two decisions differ from the shortest form of the official Fastify guide:
//
// 1. The URL is built from the CONFIGURED origin, not from the Host header. The Host header is
//    sent by the caller, and Better Auth uses the request URL in some of its checks.
// 2. Every Set-Cookie is forwarded. Reading `headers.forEach` or `Object.fromEntries(headers)`
//    gives one Set-Cookie at most, so a second cookie (a cache cookie, a cleared cookie) would be
//    lost without any error. `getSetCookie()` returns them all.
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyReply, FastifyRequest } from "fastify";

/** Headers that must not be copied to the Fetch request: the body is re-serialised, so its length changes. */
const REQUEST_HEADERS_NOT_COPIED = ["content-length", "transfer-encoding"] as const;

/** Headers Fastify owns on the way out: it sets the length itself, and the connection is not ours to manage. */
const RESPONSE_HEADERS_NOT_COPIED = new Set([
  "content-length",
  "transfer-encoding",
  "connection",
  "set-cookie",
]);

/** `origin` is `new URL(baseURL).origin`, for example `http://localhost:4000`. */
export function toFetchRequest(request: FastifyRequest, origin: string): Request {
  const headers = fromNodeHeaders(request.headers);
  for (const name of REQUEST_HEADERS_NOT_COPIED) headers.delete(name);

  const method = request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD" && request.body !== undefined;

  // `request.url` always starts with "/", so this cannot turn into another host ("//evil.example").
  return new Request(`${origin}${request.url}`, {
    method,
    headers,
    // Fastify has already parsed the JSON, so the bytes are produced again from the object. That
    // is fine for Better Auth's own JSON endpoints. Whether it is safe in general (key order,
    // number formatting) is T0b.3's question, and webhooks never go through here.
    ...(hasBody ? { body: JSON.stringify(request.body) } : {}),
  });
}

export async function sendFetchResponse(
  reply: FastifyReply,
  response: Response,
): Promise<FastifyReply> {
  reply.status(response.status);

  response.headers.forEach((value, name) => {
    if (!RESPONSE_HEADERS_NOT_COPIED.has(name.toLowerCase())) reply.header(name, value);
  });

  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) reply.header("set-cookie", cookies);

  if (!response.body) {
    // `reply.send(null)` would put the four characters "null" in the body of a 302 or a 204
    // (measured in fetch-bridge.test.ts), and the guide's snippet sends null in that case.
    return reply.send();
  }
  // Bytes, not text: nothing here should decode or re-encode what Better Auth produced.
  return reply.send(Buffer.from(await response.arrayBuffer()));
}
