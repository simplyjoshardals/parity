import { afterEach, describe, expect, it, vi } from "vitest";
import DevLayout from "../app/(dev)/dev/layout";
import { devRoutesEnabled } from "../lib/dev";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("devRoutesEnabled", () => {
  it.each([
    ["development", true],
    ["test", true],
    ["production", false],
    [undefined, false],
    ["", false],
    ["Production", false],
    ["staging", false],
  ])("NODE_ENV %j gives %s", (nodeEnv, expected) => {
    expect(devRoutesEnabled(nodeEnv)).toBe(expected);
  });
});

describe("the /dev layout", () => {
  it("serves its children outside production", () => {
    vi.stubEnv("NODE_ENV", "development");

    expect(DevLayout({ children: "child" })).toBe("child");
  });

  it("answers 404 for everything under /dev in production", () => {
    vi.stubEnv("NODE_ENV", "production");

    let thrown: unknown;
    try {
      DevLayout({ children: "child" });
    } catch (error) {
      thrown = error;
    }

    // Next's notFound() throws an error whose digest carries the status. Rendering it as a 404 is
    // Next's job; what is ours to prove is that the layout refuses instead of returning children.
    expect(thrown).toBeInstanceOf(Error);
    expect(String((thrown as { digest?: unknown }).digest)).toContain("404");
  });
});
