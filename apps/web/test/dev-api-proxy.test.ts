import { describe, expect, it } from "vitest";
import { devApiRewrites } from "../lib/dev-api-proxy";

describe("devApiRewrites", () => {
  it("sends /api/* to the API in development and keeps the /api prefix", () => {
    expect(devApiRewrites("development", "http://127.0.0.1:4000")).toEqual([
      { source: "/api/:path*", destination: "http://127.0.0.1:4000/api/:path*" },
    ]);
  });

  it("defaults to the API's own default address when API_INTERNAL_URL is unset or empty", () => {
    const expected = [{ source: "/api/:path*", destination: "http://127.0.0.1:4000/api/:path*" }];
    expect(devApiRewrites("development", undefined)).toEqual(expected);
    expect(devApiRewrites("development", "")).toEqual(expected);
  });

  it("follows API_INTERNAL_URL and accepts https and a trailing slash", () => {
    expect(devApiRewrites("development", "https://api.internal:8443/")).toEqual([
      { source: "/api/:path*", destination: "https://api.internal:8443/api/:path*" },
    ]);
  });

  it.each(["production", "test", undefined, ""])(
    "adds no rewrite when NODE_ENV is %j",
    (nodeEnv) => {
      expect(devApiRewrites(nodeEnv, "http://127.0.0.1:4000")).toEqual([]);
    },
  );

  it("does not read API_INTERNAL_URL outside development, so a bad value cannot break a build", () => {
    expect(devApiRewrites("production", "not a url")).toEqual([]);
  });

  it.each([
    ["a path", "http://127.0.0.1:4000/api/v1"],
    ["a query", "http://127.0.0.1:4000?x=1"],
    ["credentials", "http://user:pass@127.0.0.1:4000"],
    ["another scheme", "ftp://127.0.0.1:4000"],
    ["no scheme", "127.0.0.1:4000"],
    ["text", "not a url"],
  ])("stops the dev server for %s in API_INTERNAL_URL", (_label, value) => {
    expect(() => devApiRewrites("development", value)).toThrow(
      /API_INTERNAL_URL must be an origin/,
    );
  });
});
