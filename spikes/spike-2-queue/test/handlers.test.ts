import { describe, expect, it } from "vitest";
import { effectKey, parseOrderPayload } from "../src/handlers.js";

describe("parseOrderPayload", () => {
  it("accepts an object with a ref and ignores extra fields", () => {
    expect(parseOrderPayload({ ref: "order-1", extra: true })).toEqual({
      ok: true,
      value: { ref: "order-1" },
    });
  });

  it.each([
    null,
    undefined,
    "ref",
    42,
    [],
    {},
    { ref: "" },
    { ref: "   " },
    { ref: 7 },
    { ref: null },
  ])("refuses %j", (data) => {
    expect(parseOrderPayload(data)).toMatchObject({ ok: false });
  });
});

describe("effectKey", () => {
  it("is built from the business reference, not from any job id", () => {
    expect(effectKey("order-1")).toBe("order:order-1");
  });
});
