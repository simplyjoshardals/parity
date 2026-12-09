// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/"}
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Money } from "../components/domain/Money";

// fireEvent, not userEvent: userEvent installs its own clipboard on navigator, which would hide
// the stubs below. These tests are about what Money does with the clipboard it is given.

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function stubClipboard(writeText: (text: string) => Promise<void>) {
  const spy = vi.fn(writeText);
  vi.stubGlobal("navigator", { clipboard: { writeText: spy } });
  return spy;
}

const button = (name: string) => screen.getByRole("button", { name });

/** Clicks and lets the clipboard promise settle. */
async function click(name: string) {
  await act(async () => {
    fireEvent.click(button(name));
  });
}

describe("MoneyCopy: success", () => {
  it("copies exactly the displayed text, brackets and symbol included", async () => {
    const writeText = stubClipboard(() => Promise.resolve());
    render(<Money value={{ minor: "-15000", currency: "NGN" }} copyable />);

    await click("Copy minus ₦150.00");

    expect(writeText).toHaveBeenCalledExactlyOnceWith("(₦150.00)");
  });

  it("copies a plain figure and a positive difference as shown", async () => {
    const writeText = stubClipboard(() => Promise.resolve());
    render(
      <>
        <Money value={{ minor: "123456789", currency: "NGN" }} copyable />
        <Money value={{ minor: "15000", currency: "NGN" }} mode="difference" copyable />
      </>,
    );

    await click("Copy ₦1,234,567.89");
    await click("Copy plus ₦150.00");

    expect(writeText.mock.calls).toEqual([["₦1,234,567.89"], ["+₦150.00"]]);
  });

  it("confirms with a visible label and an announcement, then clears both", async () => {
    stubClipboard(() => Promise.resolve());
    render(<Money value={{ minor: "-15000", currency: "NGN" }} copyable />);

    await click("Copy minus ₦150.00");

    expect(screen.getByText("Copied")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Copied minus ₦150.00");

    act(() => {
      vi.advanceTimersByTime(1500);
    });

    expect(screen.queryByText("Copied")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("keeps the label for a full 1.5 seconds after the latest click", async () => {
    stubClipboard(() => Promise.resolve());
    render(<Money value={{ minor: "100", currency: "NGN" }} copyable />);

    await click("Copy ₦1.00");
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    await click("Copy ₦1.00");
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(screen.getByText("Copied")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(screen.queryByText("Copied")).toBeNull();
  });

  it("works from the keyboard", async () => {
    const writeText = stubClipboard(() => Promise.resolve());
    render(<Money value={{ minor: "100", currency: "NGN" }} copyable />);

    const control = button("Copy ₦1.00");
    control.focus();
    expect(document.activeElement).toBe(control);
    // A native button turns Enter and Space into a click, which is all this relies on.
    expect(control.tagName).toBe("BUTTON");
    expect(control.getAttribute("type")).toBe("button");
    await click("Copy ₦1.00");

    expect(writeText).toHaveBeenCalledOnce();
  });
});

describe("MoneyCopy: failure is never silent", () => {
  it("says Copy failed when the browser refuses (permission denied)", async () => {
    stubClipboard(() => Promise.reject(new DOMException("denied", "NotAllowedError")));
    render(<Money value={{ minor: "100", currency: "NGN" }} copyable />);

    await click("Copy ₦1.00");

    expect(screen.getByText("Copy failed")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Copy failed for ₦1.00");
    expect(screen.queryByText("Copied")).toBeNull();
  });

  it("says Copy failed when there is no clipboard at all (an insecure page)", async () => {
    vi.stubGlobal("navigator", {});
    render(<Money value={{ minor: "100", currency: "NGN" }} copyable />);

    await click("Copy ₦1.00");

    expect(screen.getByText("Copy failed")).toBeTruthy();
  });

  it("says Copy failed when writeText throws instead of rejecting", async () => {
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: () => {
          throw new Error("boom");
        },
      },
    });
    render(<Money value={{ minor: "100", currency: "NGN" }} copyable />);

    await click("Copy ₦1.00");

    expect(screen.getByText("Copy failed")).toBeTruthy();
  });

  it("clears the failure label after 1.5 seconds and lets a later click succeed", async () => {
    let fail = true;
    const writeText = stubClipboard(() =>
      fail ? Promise.reject(new Error("no")) : Promise.resolve(),
    );
    render(<Money value={{ minor: "100", currency: "NGN" }} copyable />);

    await click("Copy ₦1.00");
    expect(screen.getByText("Copy failed")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(screen.queryByText("Copy failed")).toBeNull();

    fail = false;
    await click("Copy ₦1.00");

    expect(screen.getByText("Copied")).toBeTruthy();
    expect(writeText).toHaveBeenCalledTimes(2);
  });
});

describe("MoneyCopy: a clipboard that never answers", () => {
  it("says Copy failed after 2 seconds instead of staying silent", async () => {
    stubClipboard(() => new Promise<void>(() => undefined));
    render(<Money value={{ minor: "100", currency: "NGN" }} copyable />);

    await click("Copy ₦1.00");
    expect(screen.queryByText("Copy failed")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(screen.getByText("Copy failed")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Copy failed for ₦1.00");
  });

  it("does not turn into Copied if the clipboard answers after the deadline", async () => {
    let answer: () => void = () => undefined;
    stubClipboard(
      () =>
        new Promise<void>((resolve) => {
          answer = resolve;
        }),
    );
    render(<Money value={{ minor: "100", currency: "NGN" }} copyable />);

    await click("Copy ₦1.00");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    await act(async () => {
      answer();
    });

    expect(screen.getByText("Copy failed")).toBeTruthy();
    expect(screen.queryByText("Copied")).toBeNull();
  });

  it("leaves no stray deadline timer behind after a normal copy", async () => {
    stubClipboard(() => Promise.resolve());
    render(<Money value={{ minor: "100", currency: "NGN" }} copyable />);

    await click("Copy ₦1.00");

    // Only the 1.5 second label timer is left. A leaked deadline timer would make this 2.
    expect(vi.getTimerCount()).toBe(1);
  });
});

describe("MoneyCopy: lifecycle", () => {
  it("does not touch the page after it is removed while the label is showing", async () => {
    stubClipboard(() => Promise.resolve());
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { unmount } = render(<Money value={{ minor: "100", currency: "NGN" }} copyable />);

    await click("Copy ₦1.00");
    unmount();
    act(() => {
      vi.advanceTimersByTime(5000);
    });

    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
