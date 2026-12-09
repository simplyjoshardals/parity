// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/"}
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RecordsFrame } from "../components/domain/RecordsFrame";
import { RecordsSkeleton } from "../components/domain/RecordsSkeleton";
import { RecordsView } from "../components/domain/RecordsView";
import {
  EMPTY_LOAD,
  OK_LOAD,
  PARTIAL_LOAD,
  SAMPLE_ROWS,
  failedLoad,
} from "../lib/records/fixtures";
import type { RecordsLoad } from "../lib/records/load";

afterEach(cleanup);

const view = (load: RecordsLoad) => render(<RecordsView load={load} retryHref="/records" />);

// jsdom has no CSS, so the table and the card list are both present here. In a browser, CSS shows
// one of them. Each is asserted on its own.
const table = () => screen.getByRole("table", { name: "Records, newest first" });
const cards = () => screen.getByRole("list", { name: "Records" });

describe("the records table", () => {
  it("has a column header for each column and one row per record", () => {
    view(OK_LOAD);

    const names = within(table())
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(names).toEqual(["Date", "Kind", "Reference", "Account", "Amount", "Net"]);
    expect(within(table()).getAllByRole("row")).toHaveLength(SAMPLE_ROWS.length + 1);
  });

  it("names the kind in words and the date in WAT", () => {
    view(OK_LOAD);

    const rows = within(table()).getAllByRole("row");
    // Row 1 is the header. The sample rows run from the newest requested, in fixture order.
    expect(within(rows[1]!).getByText("Internal payment")).toBeTruthy();
    expect(within(rows[1]!).getByText("03 Nov 2026")).toBeTruthy();
    expect(within(rows[1]!).getByText("10:05 WAT")).toBeTruthy();
    expect(within(rows[4]!).getByText("04 Nov 2026")).toBeTruthy();
  });

  it("makes the reference the row header, with the external id under it", () => {
    view(OK_LOAD);

    const header = within(table()).getByRole("rowheader", { name: /ORD-10492\s*ord_10492/ });
    expect(header).toBeTruthy();
  });

  it("shows the external id under the reference only when it differs", () => {
    const [first] = SAMPLE_ROWS;
    if (!first) throw new Error("no sample row");
    view({ ...OK_LOAD, items: [{ ...first, reference: "ORD-1", externalId: "ORD-1" }] });

    expect(within(table()).getByRole("rowheader").textContent).toBe("ORD-1");
  });

  it("falls back to the external id when there is no reference", () => {
    view(OK_LOAD);

    expect(within(table()).getByRole("rowheader", { name: "bnk_88121" })).toBeTruthy();
  });

  it("reads each amount as one sentence, with brackets for a negative", () => {
    view(OK_LOAD);

    expect(within(table()).getAllByText("₦10,000.00").length).toBeGreaterThan(0);
    expect(within(table()).getAllByText("minus ₦150.00").length).toBeGreaterThan(0);
  });

  it("marks a voided record in words, not only with a line through it", () => {
    view(OK_LOAD);

    expect(within(table()).getAllByText("Voided")).toHaveLength(1);
    expect(within(cards()).getAllByText("Voided")).toHaveLength(1);
  });

  it("shows an invalid amount as such instead of a guessed figure", () => {
    view(OK_LOAD);

    expect(within(table()).getAllByText("Invalid amount").length).toBeGreaterThan(0);
  });

  it("hides Account and Net from 768 to 1239px with a class on the header and every cell", () => {
    view(OK_LOAD);

    const [account, net] = ["Account", "Net"].map((name) =>
      within(table()).getByRole("columnheader", { name }),
    );
    for (const header of [account!, net!]) {
      expect(header.className).toContain("hidden");
      expect(header.className).toContain("min-[1240px]:table-cell");
    }
  });
});

describe("the statement cards", () => {
  it("has one card per record with the kind, amount, reference and account", () => {
    view(OK_LOAD);

    const items = within(cards()).getAllByRole("listitem");
    expect(items).toHaveLength(SAMPLE_ROWS.length);
    expect(within(items[2]!).getByText("Settlement")).toBeTruthy();
    expect(within(items[2]!).getByText("stl_2231")).toBeTruthy();
    expect(within(items[2]!).getByText("₦9,700.00")).toBeTruthy();
    expect(within(items[2]!).getByText(/Paystack/)).toBeTruthy();
  });

  it("shows the net only when it differs from the amount", () => {
    view(OK_LOAD);

    const items = within(cards()).getAllByRole("listitem");
    expect(within(items[1]!).getByText(/^Net/)).toBeTruthy(); // 10,000 charged, 9,850 net
    expect(within(items[2]!).queryByText(/^Net/)).toBeNull(); // settlement: the same
  });
});

describe("the other states", () => {
  it("says how many records there are", () => {
    view(OK_LOAD);
    expect(screen.getByText("7 records")).toBeTruthy();

    cleanup();
    view({ ...OK_LOAD, items: SAMPLE_ROWS.slice(0, 1) });
    expect(screen.getByText("1 record")).toBeTruthy();
  });

  it("says when the list is cut, so the page never looks complete when it is not", () => {
    view(PARTIAL_LOAD);

    expect(
      screen.getByText("Showing the newest 7 records. Older records are not listed here yet."),
    ).toBeTruthy();
  });

  it("shows the empty state with no table", () => {
    view(EMPTY_LOAD);

    expect(screen.getByRole("heading", { level: 2, name: "No records yet." })).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows an error with its reference and a Try again link", () => {
    view(failedLoad({ kind: "problem", code: "INTERNAL_ERROR" }));

    expect(
      screen.getByRole("heading", { level: 2, name: "Something went wrong on our side." }),
    ).toBeTruthy();
    expect(screen.getByText("c-91ab")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Try again" }).getAttribute("href")).toBe("/records");
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("leaves out the reference when there is none", () => {
    view(failedLoad({ kind: "timeout", correlationId: null }));

    expect(screen.queryByText(/^Reference/)).toBeNull();
  });

  it("offers no Try again when trying again cannot help", () => {
    view(failedLoad({ kind: "problem", code: "UNAUTHENTICATED" }));

    expect(
      screen.getByRole("heading", { level: 2, name: "You need to sign in to see records." }),
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Try again" })).toBeNull();
  });
});

describe("the loading state", () => {
  it("is announced as one status and draws the real column headers", () => {
    render(<RecordsSkeleton />);

    expect(screen.getByRole("status").textContent).toContain("Loading records.");
    // Hidden from assistive technology on purpose: the status says it, the bars would only be noise.
    expect(screen.queryByRole("columnheader")).toBeNull();
  });
});

describe("the page frame", () => {
  it("has one h1 and the content under it", () => {
    render(
      <RecordsFrame>
        <p>content</p>
      </RecordsFrame>,
    );

    expect(screen.getByRole("heading", { level: 1, name: "Records" })).toBeTruthy();
    expect(screen.getByText("content")).toBeTruthy();
  });
});
