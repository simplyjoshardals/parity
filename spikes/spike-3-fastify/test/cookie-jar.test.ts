import { describe, expect, it } from "vitest";
import { CookieJar, isCleared, parseSetCookie, tamperCookie } from "./cookie-jar.js";
import { readPageState } from "./stack-client.js";

const NOW = new Date("2026-12-12T12:00:00Z");

describe("parseSetCookie", () => {
  it("reads the attributes Better Auth sets on the session cookie", () => {
    const cookie = parseSetCookie(
      "better-auth.session_token=abc.def%2Bghi%3D; Max-Age=604800; Path=/; HttpOnly; SameSite=Lax",
    );
    expect(cookie).toEqual({
      name: "better-auth.session_token",
      value: "abc.def%2Bghi%3D",
      domain: null,
      path: "/",
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
      maxAge: 604800,
      expires: null,
    });
  });

  it("reads attribute names in any case, and Domain and Secure when they are present", () => {
    const cookie = parseSetCookie("a=1; DOMAIN=example.com; secure; samesite=none; PATH=/x");
    expect(cookie).toMatchObject({
      domain: "example.com",
      secure: true,
      sameSite: "None",
      path: "/x",
    });
  });

  it("keeps an `=` inside the value, and ignores attributes it does not know", () => {
    expect(parseSetCookie("a=b=c; Partitioned; Priority=High")).toMatchObject({
      name: "a",
      value: "b=c",
    });
  });

  it("reads a SameSite value it does not know as absent, and a bad Max-Age as absent", () => {
    expect(parseSetCookie("a=1; SameSite=Sideways; Max-Age=soon")).toMatchObject({
      sameSite: null,
      maxAge: null,
    });
  });

  it("returns null for a header that is not a cookie", () => {
    expect(parseSetCookie("")).toBeNull();
    expect(parseSetCookie("no-equals-sign")).toBeNull();
    expect(parseSetCookie("=value-without-a-name")).toBeNull();
  });
});

describe("isCleared", () => {
  const cookie = (header: string) => {
    const parsed = parseSetCookie(header);
    if (parsed === null) throw new Error("test header is not a cookie");
    return parsed;
  };

  it("treats Max-Age zero or less as cleared, and a positive one as kept", () => {
    expect(isCleared(cookie("a=1; Max-Age=0"), NOW)).toBe(true);
    expect(isCleared(cookie("a=1; Max-Age=-5"), NOW)).toBe(true);
    expect(isCleared(cookie("a=1; Max-Age=60"), NOW)).toBe(false);
  });

  it("lets Max-Age win over Expires, as the RFC says", () => {
    expect(isCleared(cookie("a=1; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT"), NOW)).toBe(
      false,
    );
    expect(isCleared(cookie("a=1; Max-Age=0; Expires=Fri, 01 Jan 2100 00:00:00 GMT"), NOW)).toBe(
      true,
    );
  });

  it("reads Expires against the clock it is given", () => {
    expect(isCleared(cookie("a=1; Expires=Thu, 01 Jan 1970 00:00:00 GMT"), NOW)).toBe(true);
    expect(isCleared(cookie("a=1; Expires=Fri, 01 Jan 2100 00:00:00 GMT"), NOW)).toBe(false);
  });

  it("reads an empty value with no lifetime as cleared", () => {
    expect(isCleared(cookie("a=; Path=/"), NOW)).toBe(true);
    expect(isCleared(cookie("a=1; Path=/"), NOW)).toBe(false);
  });
});

describe("CookieJar", () => {
  it("is empty at first: no Cookie header at all, not an empty one", () => {
    expect(new CookieJar().header()).toBeUndefined();
  });

  it("stores every cookie of a response and sends them all back", () => {
    const jar = new CookieJar();
    const parsed = jar.store([
      "better-auth.session_token=tok; Path=/; HttpOnly",
      "other=two; Path=/",
    ]);
    expect(parsed.map((cookie) => cookie.name)).toEqual(["better-auth.session_token", "other"]);
    expect(jar.header()).toBe("better-auth.session_token=tok; other=two");
    expect(jar.get("other")).toBe("two");
  });

  it("replaces a cookie with the same name, and drops one the server clears", () => {
    const jar = new CookieJar();
    jar.store(["a=1", "b=2"]);
    jar.store(["a=3"]);
    expect(jar.header()).toBe("a=3; b=2");
    jar.store(["a=; Max-Age=0; Path=/"]);
    expect(jar.header()).toBe("b=2");
    jar.store(["b=; Max-Age=0"]);
    expect(jar.header()).toBeUndefined();
  });

  it("applies the headers of one response in order, so a clear and a set in one response both count", () => {
    const jar = new CookieJar();
    jar.store(["a=old"]);
    jar.store(["a=; Max-Age=0", "a=new"]);
    expect(jar.get("a")).toBe("new");
  });

  it("skips a header that is not a cookie", () => {
    const jar = new CookieJar();
    expect(jar.store(["garbage", "a=1"])).toHaveLength(1);
    expect(jar.header()).toBe("a=1");
  });
});

describe("tamperCookie", () => {
  it("changes only the last character of the named cookie's value", () => {
    expect(
      tamperCookie("x=1; better-auth.session_token=abc.def%3D; y=2", "better-auth.session_token"),
    ).toBe("x=1; better-auth.session_token=abc.def%3A; y=2");
    expect(tamperCookie("s=abcA", "s")).toBe("s=abcB");
  });

  it("never returns the cookie unchanged", () => {
    for (const last of ["A", "B", "z", "0", "="]) {
      const header = `s=value${last}`;
      expect(tamperCookie(header, "s"), header).not.toBe(header);
    }
  });

  it("throws when the cookie is not there, or has no value, instead of sending an untouched one", () => {
    expect(() => tamperCookie("other=1", "s")).toThrow(/no s cookie/);
    expect(() => tamperCookie("s=", "s")).toThrow(/no s cookie/);
    expect(() => tamperCookie("", "s")).toThrow(/no s cookie/);
  });

  it("does not touch a cookie whose name only starts the same way", () => {
    expect(() => tamperCookie("session_extra=abc", "session")).toThrow(/no session cookie/);
  });
});

describe("readPageState (the result element of the spike's Next page)", () => {
  it("reads the data attributes of #me-result without their prefix", () => {
    const html =
      '<html><body><main><h1>t</h1><section id="me-result" data-kind="rejected" data-status="401" data-code="UNAUTHENTICATED"><p>x</p></section></main></body></html>';
    expect(readPageState(html)).toEqual({
      kind: "rejected",
      status: "401",
      code: "UNAUTHENTICATED",
    });
  });

  it("reads the attributes whatever their order, and unescapes what React escaped", () => {
    const html =
      '<section data-name="Ada &quot;A&quot; &amp; Co" id="me-result" data-kind="signed_in" data-email="a&#x27;b@example.com">';
    expect(readPageState(html)).toEqual({
      name: 'Ada "A" & Co',
      kind: "signed_in",
      email: "a'b@example.com",
    });
  });

  it("returns null when the response is not the spike page", () => {
    expect(readPageState('{"code":"UNAUTHENTICATED"}')).toBeNull();
    expect(readPageState("<html><body>Internal Server Error</body></html>")).toBeNull();
    // An element with a similar id is not the result element.
    expect(readPageState('<section id="me-result-extra" data-kind="x">')).toBeNull();
  });
});
