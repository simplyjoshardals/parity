// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/"}
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Money } from "../components/domain/Money";

afterEach(cleanup);

const naira = (minor: string) => ({ minor, currency: "NGN" });

describe("Money: a valid figure", () => {
  it("gives screen readers one spoken sentence and hides the drawn pieces", () => {
    render(<Money value={naira("-15000")} />);

    expect(screen.getByText("minus ₦150.00")).toBeTruthy();
    expect(screen.getByText(".00").closest('[aria-hidden="true"]')).not.toBeNull();
    expect(screen.getByText("₦").closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it("draws exactly the text that would be copied", () => {
    render(<Money value={naira("-15000")} />);

    const drawn = screen.getByText(
      (_, element) =>
        element?.getAttribute("aria-hidden") === "true" && element.textContent === "(₦150.00)",
    );
    expect(drawn).toBeTruthy();
  });

  it("reserves the width of a closing bracket on a figure that has none", () => {
    render(<Money value={naira("123456789")} />);

    // The reserved bracket is invisible (a CSS class), so the decimal points line up with a
    // negative figure in the same column. jsdom has no CSS, so what is checked is that it is
    // there and that the spoken text does not include it.
    const drawn = screen.getByText(
      (_, element) =>
        element?.getAttribute("aria-hidden") === "true" && element.textContent === "₦1,234,567.89)",
    );
    expect(drawn).toBeTruthy();
    expect(screen.getByText("₦1,234,567.89")).toBeTruthy();
  });

  it("shows the integer kobo as the tooltip", () => {
    render(<Money value={naira("970000")} />);

    expect(screen.getByTitle("970000 kobo")).toBeTruthy();
  });

  it("is plain text with no control unless it is copyable", () => {
    render(<Money value={naira("970000")} />);

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("speaks a plus for a positive difference and leaves a zero difference plain", () => {
    render(
      <>
        <Money value={naira("15000")} mode="difference" />
        <Money value={naira("0")} mode="difference" />
      </>,
    );

    expect(screen.getByText("plus ₦150.00")).toBeTruthy();
    expect(screen.getByText("₦0.00")).toBeTruthy();
  });

  it("writes another currency with its ISO code", () => {
    render(<Money value={{ minor: "-1200", currency: "USD" }} />);

    expect(screen.getByText("minus USD 12.00")).toBeTruthy();
  });
});

describe("Money: copyable", () => {
  it("is a button named after what it copies, in spoken form", () => {
    render(<Money value={naira("-15000")} copyable />);

    expect(screen.getByRole("button", { name: "Copy minus ₦150.00" })).toBeTruthy();
  });

  it("has a status region ready before anything is copied", () => {
    render(<Money value={naira("100")} copyable />);

    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("is a single tab stop per figure", () => {
    render(
      <>
        <Money value={naira("100")} copyable />
        <Money value={naira("200")} copyable />
        <Money value={naira("300")} />
      </>,
    );

    expect(screen.getAllByRole("button")).toHaveLength(2);
  });
});

describe("Money: an amount that cannot be shown", () => {
  it.each([
    ["a float", "97.50", "NGN", "whole number of kobo"],
    ["too large", "9223372036854775808", "NGN", "64-bit"],
    ["a bad currency", "100", "ngn", "currency"],
  ])("shows an invalid mark, not a figure, for %s", (_label, minor, currency, hint) => {
    render(<Money value={{ minor, currency }} />);

    const mark = screen.getByText("Invalid amount");
    expect(mark.getAttribute("title")).toContain(hint);
    expect(screen.queryByText(".00")).toBeNull();
  });

  it("is not copyable even when asked", () => {
    render(<Money value={{ minor: "1e3", currency: "NGN" }} copyable />);

    expect(screen.getByText("Invalid amount")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
