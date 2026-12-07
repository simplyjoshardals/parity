import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { serializeThemeCookie, THEME_COOKIE } from "../lib/theme/theme";

// public/theme-init.js is the blocking script that prevents a theme flash. It cannot import the
// theme module, so this test runs the real file against a fake page and keeps the two in step.

const script = readFileSync(new URL("../public/theme-init.js", import.meta.url), "utf8");

type Environment = { cookie: string; prefersDark: boolean | "throws" | "missing" };

function runScript({ cookie, prefersDark }: Environment): string | null {
  const attributes = new Map<string, string>();
  const matchMedia = () => {
    if (prefersDark === "throws") throw new Error("matchMedia failed");
    return { matches: prefersDark === true };
  };
  runInNewContext(script, {
    document: {
      cookie,
      documentElement: {
        setAttribute: (name: string, value: string) => attributes.set(name, value),
      },
    },
    window: prefersDark === "missing" ? {} : { matchMedia },
  });
  return attributes.get("data-theme") ?? null;
}

describe("public/theme-init.js", () => {
  it("uses a stored light or dark choice whatever the operating system prefers", () => {
    expect(runScript({ cookie: `${THEME_COOKIE}=light`, prefersDark: true })).toBe("light");
    expect(runScript({ cookie: `a=1; ${THEME_COOKIE}=dark; b=2`, prefersDark: false })).toBe(
      "dark",
    );
  });

  it("follows the operating system for system or no cookie", () => {
    expect(runScript({ cookie: `${THEME_COOKIE}=system`, prefersDark: true })).toBe("dark");
    expect(runScript({ cookie: "", prefersDark: true })).toBe("dark");
    expect(runScript({ cookie: "", prefersDark: false })).toBe("light");
  });

  it("treats a damaged cookie as system", () => {
    expect(runScript({ cookie: `${THEME_COOKIE}=nonsense`, prefersDark: true })).toBe("dark");
  });

  it("falls back to light when matchMedia is missing or throws, and never throws itself", () => {
    expect(runScript({ cookie: "", prefersDark: "missing" })).toBe("light");
    expect(runScript({ cookie: "", prefersDark: "throws" })).toBe("light");
  });

  it("reads the cookie that the app writes", () => {
    const written = serializeThemeCookie("dark").split(";")[0] ?? "";
    expect(runScript({ cookie: written, prefersDark: false })).toBe("dark");
  });
});
