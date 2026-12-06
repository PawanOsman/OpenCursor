/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { clearOnExitTargets, cookieDecision, isThirdParty, siteOf, stripHeader } from "./cookiesPolicy";
import { defaultBrowserSettings } from "./settings";

const policy = (over: Partial<ReturnType<typeof defaultBrowserSettings>["cookies"]> = {}) => ({ ...defaultBrowserSettings().cookies, ...over });

describe("site and third-party detection", () => {
  it("approximates the registrable domain", () => {
    expect(siteOf("a.b.example.com")).toBe("example.com");
    expect(siteOf("shop.example.co.uk")).toBe("example.co.uk");
    expect(siteOf("localhost")).toBe("localhost");
    expect(siteOf("127.0.0.1")).toBe("127.0.0.1");
  });
  it("compares request and top-level site", () => {
    expect(isThirdParty("https://cdn.example.com/x", "https://www.example.com/")).toBe(false);
    expect(isThirdParty("https://tracker.net/x", "https://www.example.com/")).toBe(true);
    expect(isThirdParty("https://tracker.net/x", undefined)).toBe(false);
    expect(isThirdParty("data:text/plain,x", "https://a.com/")).toBe(false);
  });
});

describe("cookieDecision", () => {
  it("allows everything by default and blocks all third parties on request", () => {
    expect(cookieDecision(policy(), "https://t.net/", "https://a.com/")).toBe("allow");
    expect(cookieDecision(policy({ thirdParty: "block" }), "https://t.net/", "https://a.com/")).toBe("block");
    expect(cookieDecision(policy({ thirdParty: "block" }), "https://cdn.a.com/", "https://a.com/")).toBe("allow");
  });
  it("blockTracking only blocks known trackers", () => {
    const p = policy({ thirdParty: "blockTracking" });
    expect(cookieDecision(p, "https://stats.doubleclick.net/p", "https://a.com/")).toBe("block");
    expect(cookieDecision(p, "https://api.other.io/p", "https://a.com/")).toBe("allow");
  });
  it("per-domain rules override the general policy", () => {
    const p = policy({ thirdParty: "block", perDomain: [{ pattern: "*.partner.com", mode: "allow" }, { pattern: "bad.com", mode: "block" }] });
    expect(cookieDecision(p, "https://id.partner.com/", "https://a.com/")).toBe("allow");
    expect(cookieDecision(policy({ perDomain: [{ pattern: "bad.com", mode: "block" }] }), "https://bad.com/", "https://bad.com/")).toBe("block");
  });
});

describe("helpers", () => {
  it("strips headers case-insensitively", () => { expect(stripHeader({ Cookie: "a", Accept: "b" }, "cookie")).toEqual({ Accept: "b" }); });
  it("keeps exceptions when clearing on exit", () => {
    expect(clearOnExitTargets([".a.com", "keep.com", "b.net"], ["keep.com"])).toEqual([".a.com", "b.net"]);
  });
});
