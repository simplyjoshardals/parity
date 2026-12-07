"use client";

import { useEffect, useState, type ChangeEvent } from "react";
import {
  serializeThemeCookie,
  THEME_PREFERENCES,
  type ResolvedTheme,
  type ThemePreference,
} from "../../lib/theme/theme";
import { Icon, type IconName } from "../icons/Icon";

const options: Record<ThemePreference, { label: string; icon: IconName }> = {
  light: { label: "Light", icon: "theme-light" },
  dark: { label: "Dark", icon: "theme-dark" },
  system: { label: "System", icon: "theme-system" },
};

const DARK_QUERY = "(prefers-color-scheme: dark)";

function systemTheme(): ResolvedTheme {
  return typeof window.matchMedia === "function" && window.matchMedia(DARK_QUERY).matches
    ? "dark"
    : "light";
}

function applyTheme(preference: ThemePreference) {
  document.documentElement.setAttribute(
    "data-theme",
    preference === "system" ? systemTheme() : preference,
  );
}

/**
 * The theme control. A fieldset of native radios, so the arrow keys, the group label and the
 * checked state come from the browser. The choice is written to the parity-theme cookie, which
 * the server reads on the next request, so a reload never flashes.
 */
export function ThemeToggle({ initial }: { initial: ThemePreference }) {
  const [preference, setPreference] = useState<ThemePreference>(initial);

  // While "system" is chosen, follow the operating system if it changes with the page open.
  useEffect(() => {
    if (preference !== "system" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(DARK_QUERY);
    const follow = () => applyTheme("system");
    query.addEventListener("change", follow);
    return () => query.removeEventListener("change", follow);
  }, [preference]);

  function choose(event: ChangeEvent<HTMLInputElement>) {
    const next = THEME_PREFERENCES.find((value) => value === event.target.value);
    if (!next) return;
    setPreference(next);
    // If cookies are blocked the cookie is simply not stored. The theme still changes for this
    // visit, and nothing fails.
    document.cookie = serializeThemeCookie(next);
    applyTheme(next);
  }

  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className="mb-2 text-caption uppercase text-muted">Theme</legend>
      <div className="inline-flex border border-rule-strong">
        {THEME_PREFERENCES.map((value) => (
          <label
            key={value}
            className="flex min-h-11 cursor-pointer items-center gap-2 border-b-2 border-r border-b-transparent border-r-rule-strong bg-sunk px-3 text-body text-muted last:border-r-0 has-checked:border-b-accent has-checked:bg-accent-soft has-checked:text-ink has-focus-visible:relative has-focus-visible:z-10 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-(--focus)"
          >
            <input
              type="radio"
              name="theme"
              value={value}
              checked={preference === value}
              onChange={choose}
              className="sr-only"
            />
            <Icon
              name={options[value].icon}
              size={20}
              weight={preference === value ? "fill" : "regular"}
            />
            {options[value].label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
