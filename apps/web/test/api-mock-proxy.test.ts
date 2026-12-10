import { describe, expect, it } from "vitest";
import { mockRequestHeaders } from "../lib/api/mock/scenario-header";

const on = { apiMode: "mock", nodeEnv: "development" } as const;
const run = (
  path: string,
  options: {
    apiMode?: string | undefined;
    nodeEnv?: string | undefined;
    headers?: HeadersInit;
  } = {},
) =>
  mockRequestHeaders({
    apiMode: "apiMode" in options ? options.apiMode : on.apiMode,
    nodeEnv: "nodeEnv" in options ? options.nodeEnv : on.nodeEnv,
    url: new URL(path, "http://localhost:3000"),
    headers: new Headers(options.headers),
  });

describe("mockRequestHeaders", () => {
  it("copies ?scenario= into the header and keeps the other headers", () => {
    const headers = run("/records?scenario=error", { headers: { cookie: "sid=1" } });

    expect(headers?.get("x-mock-scenario")).toBe("error");
    expect(headers?.get("cookie")).toBe("sid=1");
  });

  it("sends no header when the URL has no scenario", () => {
    expect(run("/records")?.has("x-mock-scenario")).toBe(false);
  });

  it("passes an empty scenario through, so serverApi can use the default", () => {
    expect(run("/records?scenario=")?.get("x-mock-scenario")).toBe("");
  });

  it("uses the first value when the parameter is repeated", () => {
    expect(run("/records?scenario=empty&scenario=error")?.get("x-mock-scenario")).toBe("empty");
  });

  it("does not judge the value: a typo reaches serverApi, which names it", () => {
    expect(run("/records?scenario=erorr")?.get("x-mock-scenario")).toBe("erorr");
  });

  it("drops a header the browser sent, and lets the URL win over it", () => {
    expect(
      run("/records", { headers: { "x-mock-scenario": "error" } })?.has("x-mock-scenario"),
    ).toBe(false);
    expect(
      run("/records?scenario=empty", { headers: { "x-mock-scenario": "error" } })?.get(
        "x-mock-scenario",
      ),
    ).toBe("empty");
  });

  it.each([
    ["a newline", "%0A"],
    ["a non-ASCII letter", "%C3%A9"],
    ["65 characters", "a".repeat(65)],
  ])("replaces a value with %s instead of throwing", (_label, value) => {
    expect(run(`/records?scenario=${value}`)?.get("x-mock-scenario")).toBe("(unreadable)");
  });

  it("does not change the headers it was given", () => {
    const original = new Headers({ cookie: "sid=1" });
    mockRequestHeaders({
      ...on,
      url: new URL("http://localhost/records?scenario=slow"),
      headers: original,
    });

    expect([...original.keys()]).toEqual(["cookie"]);
  });

  it.each([
    ["API_MODE is unset", { apiMode: undefined }],
    ["API_MODE is real", { apiMode: "real" }],
    ["API_MODE is misspelled", { apiMode: "mcok" }],
    ["NODE_ENV is production", { nodeEnv: "production" }],
    ["NODE_ENV is unset", { nodeEnv: undefined }],
  ])("does nothing when %s", (_label, options) => {
    expect(run("/records?scenario=error", options)).toBeNull();
  });
});
