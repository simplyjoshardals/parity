import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor } from "../src/routes/records/cursor.js";

const position = {
  occurredAt: "2026-11-03T13:20:00.123456Z",
  id: "00000000-0000-4000-8000-000000000404",
};
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

describe("record cursor", () => {
  it("round-trips a position, microseconds included", () => {
    expect(decodeCursor(encodeCursor(position))).toEqual(position);
  });

  it("is URL-safe text with no padding", () => {
    expect(encodeCursor(position)).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it.each([
    ["not base64", "not base64 !!"],
    ["base64 of something that is not JSON", Buffer.from("hello").toString("base64url")],
    ["a JSON string", b64("2026")],
    ["a JSON array", b64([position.occurredAt, position.id])],
    ["null", b64(null)],
    ["a missing id", b64({ t: position.occurredAt })],
    ["a missing time", b64({ i: position.id })],
    ["a number for the time", b64({ t: 20261103, i: position.id })],
    ["an extra key", b64({ t: position.occurredAt, i: position.id, x: 1 })],
    [
      "milliseconds instead of microseconds",
      b64({ t: "2026-11-03T13:20:00.123Z", i: position.id }),
    ],
    ["no zone", b64({ t: "2026-11-03T13:20:00.123456", i: position.id })],
    ["an offset", b64({ t: "2026-11-03T13:20:00.123456+01:00", i: position.id })],
    ["an impossible date", b64({ t: "2026-02-30T13:20:00.123456Z", i: position.id })],
    ["month 13", b64({ t: "2026-13-03T13:20:00.123456Z", i: position.id })],
    ["hour 25", b64({ t: "2026-11-03T25:20:00.123456Z", i: position.id })],
    ["an id that is not a uuid", b64({ t: position.occurredAt, i: "rec-1" })],
    ["SQL in the time", b64({ t: "2026-11-03'; DROP TABLE source_record;--", i: position.id })],
    ["SQL in the id", b64({ t: position.occurredAt, i: "' OR 1=1 --" })],
    ["an empty string", ""],
  ])("refuses %s", (_label, cursor) => {
    expect(decodeCursor(cursor)).toBeNull();
  });

  it("refuses a different spelling of a valid position (padding, upper-case id, key order)", () => {
    // An id with letters, so that upper-casing it really changes it.
    const position = {
      occurredAt: "2026-11-03T13:20:00.123456Z",
      id: "a1b2c3d4-e5f6-4a7b-8c9d-e1f2a3b4c5d6",
    };
    const canonical = encodeCursor(position);
    expect(decodeCursor(canonical)).toEqual(position);
    expect(decodeCursor(`${canonical}=`)).toBeNull();
    expect(decodeCursor(b64({ t: position.occurredAt, i: position.id.toUpperCase() }))).toBeNull();
    expect(
      decodeCursor(
        Buffer.from(JSON.stringify({ i: position.id, t: position.occurredAt })).toString(
          "base64url",
        ),
      ),
    ).toBeNull();
  });

  it("never throws on hostile input", () => {
    for (const hostile of ["\u0000", "%", "😀".repeat(100), "A".repeat(10_000), "e30", "W10"]) {
      expect(() => decodeCursor(hostile)).not.toThrow();
    }
  });
});
