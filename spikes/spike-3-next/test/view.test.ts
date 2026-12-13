import { describe, expect, it } from "vitest";
import type { MeState } from "../lib/me";
import { viewOf } from "../lib/view";

const USER = { id: "u1", name: "Ada Analyst", email: "ada@example.com", role: "VIEWER" } as const;

// One of every kind. `satisfies` makes the compiler complain if a state is added and not listed here.
const STATES = [
  { kind: "signed_in", user: USER },
  { kind: "rejected", status: 401, code: "UNAUTHENTICATED" },
  { kind: "rejected", status: 403, code: null },
  { kind: "unexpected_redirect", status: 307 },
  { kind: "unexpected_status", status: 500 },
  { kind: "invalid_response", status: 200, reason: "not_json" },
  { kind: "invalid_response", status: 200, reason: "wrong_shape" },
  { kind: "unreachable", reason: "timeout" },
  { kind: "unreachable", reason: "network" },
  { kind: "misconfigured", message: "API_INTERNAL_URL must be an origin." },
] as const satisfies readonly MeState[];

describe("viewOf", () => {
  it("covers every kind of state", () => {
    const kinds: readonly MeState["kind"][] = [
      "signed_in",
      "rejected",
      "unexpected_redirect",
      "unexpected_status",
      "invalid_response",
      "unreachable",
      "misconfigured",
    ];
    expect(new Set(STATES.map((state) => state.kind))).toEqual(new Set(kinds));
  });

  it("gives every state a sentence, so the page never fails silently", () => {
    for (const state of STATES) {
      expect(viewOf(state).text.length, JSON.stringify(state)).toBeGreaterThan(10);
    }
  });

  it("tells a person who is signed in, and carries the fields the stack test reads", () => {
    expect(viewOf({ kind: "signed_in", user: USER })).toEqual({
      text: "Signed in as Ada Analyst (ada@example.com), role VIEWER.",
      name: "Ada Analyst",
      email: "ada@example.com",
      role: "VIEWER",
    });
  });

  it("tells a rejection with the API's own status and code", () => {
    expect(viewOf({ kind: "rejected", status: 401, code: "UNAUTHENTICATED" })).toEqual({
      text: "The API rejected this request: 401 UNAUTHENTICATED.",
      status: 401,
      code: "UNAUTHENTICATED",
    });
  });

  it("says so when a rejection has no code, and leaves the code attribute out", () => {
    const view = viewOf({ kind: "rejected", status: 403, code: null });
    expect(view.text).toBe("The API rejected this request: 403 (no code in the body).");
    expect("code" in view).toBe(false);
  });

  it("says a redirect is wrong, so nobody reads it as a rejection", () => {
    const view = viewOf({ kind: "unexpected_redirect", status: 307 });
    expect(view.text).toContain("redirect");
    expect(view.text).toContain("should answer 401 itself");
  });

  it("never holds anything but the named fields, whatever the state", () => {
    const allowed = new Set(["text", "status", "code", "name", "email", "role", "reason"]);
    for (const state of STATES) {
      for (const key of Object.keys(viewOf(state))) {
        expect(allowed.has(key), `${state.kind}: ${key}`).toBe(true);
      }
    }
  });
});
