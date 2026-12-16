// Spike 3F (T0b.6) test helper: a `fetch` that trusts one extra certificate authority, for talking to
// Caddy's local CA over https. Node's `fetch` has no per-call option for that, and NODE_EXTRA_CA_CERTS
// is read when the process starts (too early for a `.env` file loaded by --env-file, and no use in a
// test worker). `node:https` takes the CA per request, and needs no extra dependency.
import { readFileSync } from "node:fs";
import { request } from "node:https";

const NO_BODY_STATUSES: ReadonlySet<number> = new Set([101, 204, 205, 304]);

/** Reads a PEM file, and says what is wrong if it is not one. */
export function readCertificate(
  path: string,
): { ok: true; pem: string } | { ok: false; reason: string } {
  let pem: string;
  try {
    pem = readFileSync(path, "utf8");
  } catch {
    return { ok: false, reason: "the file cannot be read" };
  }
  return pem.includes("-----BEGIN CERTIFICATE-----")
    ? { ok: true, pem }
    : { ok: false, reason: "the file is not a PEM certificate" };
}

export function createTlsFetch(caPem: string): typeof fetch {
  return (input, init) =>
    new Promise<Response>((resolve, reject) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const headers = new Headers(init?.headers);
      const body = typeof init?.body === "string" ? init.body : undefined;
      const outgoing: Record<string, string> = {};
      headers.forEach((value, name) => {
        outgoing[name] = value;
      });
      if (body !== undefined) outgoing["content-length"] = String(Buffer.byteLength(body));

      const req = request(
        {
          host: url.hostname,
          port: url.port === "" ? 443 : Number(url.port),
          path: `${url.pathname}${url.search}`,
          method: init?.method ?? "GET",
          headers: outgoing,
          ca: caPem,
          servername: url.hostname,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            const status = res.statusCode ?? 502;
            const responseHeaders = new Headers();
            for (const [name, value] of Object.entries(res.headers)) {
              if (value === undefined) continue;
              for (const item of Array.isArray(value) ? value : [value]) {
                responseHeaders.append(name, item);
              }
            }
            resolve(
              new Response(NO_BODY_STATUSES.has(status) ? null : Buffer.concat(chunks), {
                status,
                headers: responseHeaders,
              }),
            );
          });
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
}
