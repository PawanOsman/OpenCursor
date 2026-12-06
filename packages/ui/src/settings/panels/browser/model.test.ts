/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { cookieGroups, cookieKey, emptyRule, formatBytes, formatExpiry, isForbiddenHeader, joinLines, moveRule, parseIntIn, parseLines, ruleErrors, upsertRule } from "./model";

describe("line lists", () => {
  it("round trips and de-duplicates", () => {
    expect(parseLines(" a.com \n\n*.b.com\r\na.com\n")).toEqual(["a.com", "*.b.com"]);
    expect(joinLines(["a", "b"])).toBe("a\nb");
  });
});

describe("header rules", () => {
  it("new rules are invalid until a header is named", () => {
    const rule = emptyRule();
    expect(ruleErrors(rule).join()).toMatch(/header/i);
    rule.ops[0].header = "X-Test";
    expect(ruleErrors(rule)).toEqual([]);
    rule.name = " ";
    expect(ruleErrors(rule)[0]).toMatch(/name/i);
  });
  it("flags managed headers", () => {
    expect(isForbiddenHeader("Host")).toBe(true);
    expect(isForbiddenHeader(" content-length ")).toBe(true);
    expect(isForbiddenHeader("X-Custom")).toBe(false);
    const rule = emptyRule(); rule.ops[0].header = "Host";
    expect(ruleErrors(rule).join()).toMatch(/managed by the browser/);
  });
  it("reorders without mutating and upserts by id", () => {
    const list = ["a", "b", "c"];
    expect(moveRule(list, 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveRule(list, 0, -1)).toEqual(list);
    expect(moveRule(list, 2, 1)).toEqual(list);
    expect(list).toEqual(["a", "b", "c"]);
    const r = emptyRule();
    expect(upsertRule([], r)).toEqual([r]);
    expect(upsertRule([r], { ...r, name: "x" })[0].name).toBe("x");
  });
});

describe("cookies", () => {
  const c = (name: string, domain: string, extra = {}) => ({ name, value: "v", domain, path: "/", secure: false, httpOnly: false, expires: 0, session: true, ...extra });
  it("groups by normalised domain and sorts", () => {
    const groups = cookieGroups([c("b", ".example.com"), c("a", "example.com"), c("z", "alpha.org")]);
    expect(groups.map(g => g.domain)).toEqual(["alpha.org", "example.com"]);
    expect(groups[1].cookies.map(x => x.name)).toEqual(["a", "b"]);
    expect(cookieKey(c("a", "x.com"))).toBe("x.com|/|a");
  });
  it("formats expiry", () => {
    expect(formatExpiry({ expires: 0, session: true })).toBe("Session");
    expect(formatExpiry({ expires: Date.UTC(2030, 0, 2, 3, 4), session: false })).toBe("2030-01-02 03:04");
  });
});

describe("formatting", () => {
  it("formats bytes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(-1)).toBe("0 B");
  });
  it("parses clamped integers", () => {
    expect(parseIntIn("500", 0, 100)).toBe(100);
    expect(parseIntIn("abc", 0, 100)).toBeUndefined();
    expect(parseIntIn(" 7 ", 0, 100)).toBe(7);
  });
});
