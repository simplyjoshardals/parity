import { describe, expect, it } from "vitest";
import {
  parseThemePreference,
  readThemeCookie,
  serializeThemeCookie,
  serverDataTheme,
  THEME_COOKIE,
} from "../lib/theme/theme";

describe("parseThemePreference", () => {
  it("keeps light and dark", () => {
    expect(parseThemePreference("light")).toBe("light");
    expect(parseThemePreference("dark")).toBe("dark");
  });

  it.each([undefined, null, "", "system", "DARK", "blue", "dark; Path=/"])(
    "treats %j as system",
    (value) => {
      expect(parseThemePreference(value)).toBe("system");
    },
  );
});

describe("serverDataTheme", () => {
  it("renders light and dark, and nothing for system (the server cannot know)", () => {
    expect(serverDataTheme("light")).toBe("light");
    expect(serverDataTheme("dark")).toBe("dark");
    expect(serverDataTheme("system")).toBeUndefined();
  });
});

describe("the cookie", () => {
  it("is named parity-theme, lasts a year and is lax", () => {
    expect(THEME_COOKIE).toBe("parity-theme");
    expect(serializeThemeCookie("dark")).toBe(
      "parity-theme=dark; Path=/; Max-Age=31536000; SameSite=Lax",
    );
  });

  it("round-trips through a document.cookie style string", () => {
    for (const preference of ["light", "dark", "system"] as const) {
      const stored = serializeThemeCookie(preference).split(";")[0] ?? "";
      expect(readThemeCookie(`other=1; ${stored}; another=2`)).toBe(preference);
    }
  });

  it("falls back to system when absent or damaged", () => {
    expect(readThemeCookie("")).toBe("system");
    expect(readThemeCookie("other=1")).toBe("system");
    expect(readThemeCookie("parity-theme=nonsense")).toBe("system");
    expect(readThemeCookie("xparity-theme=dark")).toBe("system");
  });
});
