// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/"}
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeToggle } from "../components/islands/ThemeToggle";

type Listener = () => void;

/** A controllable prefers-color-scheme: dark query. */
function stubSystem(initiallyDark: boolean) {
  let dark = initiallyDark;
  const listeners = new Set<Listener>();
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return dark;
    },
    addEventListener: (_type: string, listener: Listener) => listeners.add(listener),
    removeEventListener: (_type: string, listener: Listener) => listeners.delete(listener),
  }));
  return {
    set(next: boolean) {
      dark = next;
      listeners.forEach((listener) => listener());
    },
    listenerCount: () => listeners.size,
  };
}

const theme = () => document.documentElement.getAttribute("data-theme");

beforeEach(() => {
  document.documentElement.removeAttribute("data-theme");
  document.cookie = "parity-theme=; Path=/; Max-Age=0";
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ThemeToggle", () => {
  it("is a labelled group of three radios with the current choice checked", () => {
    stubSystem(false);
    render(<ThemeToggle initial="dark" />);

    expect(screen.getByRole("group", { name: "Theme" })).toBeTruthy();
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect((screen.getByRole("radio", { name: "Dark" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("radio", { name: "Light" }) as HTMLInputElement).checked).toBe(false);
  });

  it("switches the page and stores the choice when Dark is picked", async () => {
    stubSystem(false);
    render(<ThemeToggle initial="light" />);

    await userEvent.click(screen.getByRole("radio", { name: "Dark" }));

    expect(theme()).toBe("dark");
    expect(document.cookie).toContain("parity-theme=dark");
    expect((screen.getByRole("radio", { name: "Dark" }) as HTMLInputElement).checked).toBe(true);
  });

  it("works from the keyboard", async () => {
    stubSystem(false);
    render(<ThemeToggle initial="light" />);

    screen.getByRole("radio", { name: "Light" }).focus();
    await userEvent.keyboard("{ArrowRight}");

    expect(theme()).toBe("dark");
  });

  it("resolves System to what the operating system prefers", async () => {
    stubSystem(true);
    render(<ThemeToggle initial="light" />);

    await userEvent.click(screen.getByRole("radio", { name: "System" }));

    expect(theme()).toBe("dark");
    expect(document.cookie).toContain("parity-theme=system");
  });

  it("follows the operating system while System is chosen, and stops when it is not", async () => {
    const system = stubSystem(false);
    render(<ThemeToggle initial="system" />);
    expect(system.listenerCount()).toBe(1);

    system.set(true);
    expect(theme()).toBe("dark");

    await userEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(system.listenerCount()).toBe(0);
    system.set(false);
    expect(theme()).toBe("light");
  });

  it("still switches when matchMedia does not exist", async () => {
    vi.stubGlobal("matchMedia", undefined);
    render(<ThemeToggle initial="light" />);

    await userEvent.click(screen.getByRole("radio", { name: "System" }));
    expect(theme()).toBe("light");

    await userEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(theme()).toBe("dark");
  });
});
