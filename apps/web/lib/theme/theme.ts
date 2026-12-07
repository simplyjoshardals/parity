// Theme preference: the pure rules. DESIGN.md section 1.2.
// The same cookie name and values are read by public/theme-init.js, which cannot import this
// file (it runs before any bundle). test/theme-init.test.ts keeps the two in step.

export const THEME_COOKIE = "parity-theme";

export const THEME_PREFERENCES = ["light", "dark", "system"] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];
export type ResolvedTheme = "light" | "dark";

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

/** Anything that is not exactly light or dark (missing, empty, garbage) means system. */
export function parseThemePreference(value: string | null | undefined): ThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}

/**
 * The data-theme attribute the server can render. For system the server cannot know the
 * operating system's choice, so it renders none and theme-init.js sets it before first paint.
 */
export function serverDataTheme(preference: ThemePreference): ResolvedTheme | undefined {
  return preference === "system" ? undefined : preference;
}

/** The value to assign to document.cookie. Readable by script on purpose: it holds no secret. */
export function serializeThemeCookie(preference: ThemePreference): string {
  return `${THEME_COOKIE}=${preference}; Path=/; Max-Age=${ONE_YEAR_SECONDS}; SameSite=Lax`;
}

/** Reads the preference out of a `document.cookie` style string. */
export function readThemeCookie(cookieHeader: string): ThemePreference {
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === THEME_COOKIE) return parseThemePreference(rest.join("="));
  }
  return "system";
}
