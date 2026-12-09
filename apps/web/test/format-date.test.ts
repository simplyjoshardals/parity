import { describe, expect, it } from "vitest";
import { formatWat, formatWatLong } from "../lib/format/date";

describe("formatWat", () => {
  it("shows Lagos time, an hour ahead of UTC", () => {
    expect(formatWat("2026-11-03T13:20:00Z")).toEqual({ date: "03 Nov 2026", time: "14:20" });
  });

  it("moves to the next day when the hour carries over", () => {
    expect(formatWat("2026-11-03T23:30:00Z")).toEqual({ date: "04 Nov 2026", time: "00:30" });
  });

  it("moves to the next year at New Year", () => {
    expect(formatWat("2026-12-31T23:59:00Z")).toEqual({ date: "01 Jan 2027", time: "00:59" });
  });

  it("writes every month out in three letters, September included", () => {
    const months = Array.from({ length: 12 }, (_, i) =>
      formatWat(`2026-${String(i + 1).padStart(2, "0")}-15T12:00:00Z`)?.date.slice(3, 6),
    );
    expect(months).toEqual([
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ]);
  });

  it("pads the day and the hour", () => {
    expect(formatWat("2026-03-05T04:07:00Z")).toEqual({ date: "05 Mar 2026", time: "05:07" });
  });

  it.each(["", "not a date", "2026-02-30T10:00:00Z"])("returns null for %j", (value) => {
    expect(formatWat(value)).toBeNull();
  });
});

describe("formatWatLong", () => {
  it("names the zone with a constant, not Intl's GMT+1", () => {
    expect(formatWatLong("2026-11-03T13:20:00Z")).toBe("03 Nov 2026, 14:20 WAT");
  });

  it("returns null for an invalid instant", () => {
    expect(formatWatLong("nope")).toBeNull();
  });
});
