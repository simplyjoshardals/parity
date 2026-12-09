import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Static guards for the single origin (T0.13, ADR 0013). They need no Docker: they read the
// Caddyfile, docker-compose.yml and the API sources as text, the same way ci-workflow.test.ts reads
// the workflow. They cannot prove the proxy forwards a request. They stop the routing, the pinned
// image and the "no CORS anywhere" rule from changing without a failing test.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (relative: string): string =>
  readFileSync(path.join(repoRoot, relative), "utf8").replace(/\r\n/g, "\n");

const caddyfile = read("Caddyfile");
const compose = read("docker-compose.yml");
const envExample = read(".env.example");
const gitattributes = read(".gitattributes");

/** The Caddyfile without comment lines, so a comment cannot satisfy or break a check. */
const caddyDirectives = caddyfile
  .split("\n")
  .filter((line) => !line.trim().startsWith("#"))
  .join("\n");

/** The text of one top-level Compose service, from its name line to the next sibling. */
function serviceBlock(name: string): string {
  const lines = compose.split("\n");
  const start = lines.findIndex((line) => line === `  ${name}:`);
  if (start === -1) throw new Error(`docker-compose.yml has no service named ${name}`);
  const rest = lines.slice(start + 1);
  const length = rest.findIndex((line) => /^ {0,2}\S/.test(line));
  return rest.slice(0, length === -1 ? rest.length : length).join("\n");
}

/** Every .ts file under a folder, as [relative path, text]. */
function sourceFiles(folder: string): [string, string][] {
  const found: [string, string][] = [];
  for (const entry of readdirSync(path.join(repoRoot, folder), { withFileTypes: true })) {
    const relative = `${folder}/${entry.name}`;
    if (entry.isDirectory()) found.push(...sourceFiles(relative));
    else if (entry.name.endsWith(".ts")) found.push([relative, read(relative)]);
  }
  return found;
}

describe("Caddyfile routing", () => {
  it("sends /api and /api/* to the API, and only those", () => {
    expect([...caddyDirectives.matchAll(/^\s*@\w+ path .*$/gm)].map((m) => m[0].trim())).toEqual([
      "@api path /api /api/*",
    ]);
    expect(caddyDirectives).toMatch(
      /handle @api \{\n\s+reverse_proxy \{\$API_UPSTREAM:[\w.-]+:\d+\}\n\s+\}/,
    );
  });

  it("sends everything else to the web app, as the last route", () => {
    expect(caddyDirectives).toMatch(
      /\n\s+handle \{\n\s+reverse_proxy \{\$WEB_UPSTREAM:[\w.-]+:\d+\}\n\s+\}\n\}/,
    );
    expect(caddyDirectives.indexOf("handle @api")).toBeLessThan(
      caddyDirectives.indexOf("handle {"),
    );
  });

  it("passes the /api prefix on unchanged, because the API serves /api/v1 itself", () => {
    expect(caddyDirectives).not.toMatch(/handle_path|strip_prefix|rewrite|uri /);
  });

  it("does not route the probes: /healthz and /readyz stay off the public origin (ADR 0006)", () => {
    expect(caddyDirectives).not.toMatch(/healthz|readyz/);
  });

  it("serves plain HTTP on a loopback port and keeps the admin endpoint off", () => {
    expect(caddyDirectives).toMatch(/^\s+auto_https off$/m);
    expect(caddyDirectives).toMatch(/^\s+admin off$/m);
    expect(caddyDirectives).toMatch(/^:80 \{$/m);
  });
});

describe("the proxy service in docker-compose.yml", () => {
  const proxy = serviceBlock("proxy");

  it("pins an exact Caddy release, not a floating tag", () => {
    expect(proxy).toMatch(/^ {4}image: caddy:\d+\.\d+\.\d+-alpine$/m);
  });

  it("publishes on loopback only, to the Caddyfile's port 80", () => {
    const ports = [...proxy.matchAll(/^ {6}- "([^"]+)"$/gm)]
      .map((m) => m[1] ?? "")
      .filter((value) => value.includes(":80"));
    expect(ports).toEqual(["127.0.0.1:${PROXY_PORT:-8080}:80"]);
  });

  it("mounts the Caddyfile read-only", () => {
    expect(proxy).toContain("- ./Caddyfile:/etc/caddy/Caddyfile:ro");
  });

  it("can reach the host from a container on Linux as well as on Docker Desktop", () => {
    expect(proxy).toContain('- "host.docker.internal:host-gateway"');
  });

  it("passes the two upstreams to the Caddyfile with the same defaults the Caddyfile has", () => {
    const caddyApi = /\{\$API_UPSTREAM:([^}]+)\}/.exec(caddyDirectives)?.[1];
    const caddyWeb = /\{\$WEB_UPSTREAM:([^}]+)\}/.exec(caddyDirectives)?.[1];
    expect(caddyApi).toBe("host.docker.internal:4000");
    expect(caddyWeb).toBe("host.docker.internal:3000");
    expect(proxy).toContain(`API_UPSTREAM: \${API_UPSTREAM:-${caddyApi}}`);
    expect(proxy).toContain(`WEB_UPSTREAM: \${WEB_UPSTREAM:-${caddyWeb}}`);
  });

  it("points at the port the API listens on by default", () => {
    expect(read("apps/api/src/config.ts")).toMatch(/^const DEFAULT_PORT = 4000;$/m);
  });

  it("leaves the database service as it was", () => {
    expect(serviceBlock("db")).toMatch(/image: postgres:17/);
    expect(serviceBlock("db")).toContain('"127.0.0.1:${DB_PORT:-5432}:5432"');
  });
});

describe("configuration files", () => {
  it("documents the three proxy variables, commented out, in .env.example", () => {
    for (const name of ["PROXY_PORT", "API_UPSTREAM", "WEB_UPSTREAM"]) {
      expect(envExample).toMatch(new RegExp(`^# ${name}=\\S+$`, "m"));
      expect(envExample).not.toMatch(new RegExp(`^${name}=`, "m"));
    }
  });

  it("forces LF line endings for the Caddyfile, which is read inside a Linux container", () => {
    expect(gitattributes).toMatch(/^Caddyfile text eol=lf$/m);
  });
});

describe("no CORS anywhere (the single origin makes it unnecessary)", () => {
  const corsText = /access-control-|@fastify\/cors|\bcors\b/i;

  it("is not in the Caddyfile", () => {
    expect(caddyDirectives).not.toMatch(corsText);
  });

  it("is not in the API's dependencies or sources", () => {
    expect(read("apps/api/package.json")).not.toMatch(corsText);
    for (const [file, text] of sourceFiles("apps/api/src")) {
      expect(text, file).not.toMatch(corsText);
    }
  });

  it("is not in the web app's config or dependencies", () => {
    expect(read("apps/web/next.config.ts")).not.toMatch(corsText);
    expect(read("apps/web/package.json")).not.toMatch(corsText);
  });
});
