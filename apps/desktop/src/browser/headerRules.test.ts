/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { applyRules, compileRules, exportRules, globToRegExp } from "./headerRules";
import { normalizeBrowserSettings, normalizeHeaderRule, validateHeaderRule, type HeaderRule } from "./settings";

const rule = (over: Partial<HeaderRule> & { ops: HeaderRule["ops"] }): HeaderRule => ({
  id: "r", enabled: true, name: "t", description: "", side: "request",
  match: { urlPattern: "*", matchType: "glob", methods: [], resourceTypes: [] }, ...over,
});
const ctx = { url: "https://api.example.com/v1/users?x=1", method: "GET", resourceType: "xhr" };

describe("matching", () => {
  it("globs: * and ** match across slashes, ? is one char, regex chars are literal", () => {
    expect(globToRegExp("https://a.com/*/x").test("https://a.com/b/x")).toBe(true);
    expect(globToRegExp("https://a.com/*/x").test("https://a.com/b/c/x")).toBe(true);
    expect(globToRegExp("https://a.com/**/x").test("https://a.com/b/c/x")).toBe(true);
    expect(globToRegExp("https://a.com/?").test("https://a.com/b")).toBe(true);
    expect(globToRegExp("https://a.com/?").test("https://a.com/bc")).toBe(false);
    expect(globToRegExp("a.com/(x)+").test("a.com/(x)+")).toBe(true);
    expect(globToRegExp("a.com").test("abcom")).toBe(false);
  });
  it("host, regex, method and resource type filters", () => {
    const run = (r: HeaderRule, c = ctx) => applyRules({}, compileRules([r], "request"), c, "request").changed;
    const ops = [{ op: "set" as const, header: "X-A", value: "1" }];
    expect(run(rule({ ops, match: { urlPattern: "*.example.com", matchType: "host", methods: [], resourceTypes: [] } }))).toBe(true);
    expect(run(rule({ ops, match: { urlPattern: "other.com", matchType: "host", methods: [], resourceTypes: [] } }))).toBe(false);
    expect(run(rule({ ops, match: { urlPattern: "/v\\d+/users", matchType: "regex", methods: [], resourceTypes: [] } }))).toBe(true);
    expect(run(rule({ ops, match: { urlPattern: "*", matchType: "glob", methods: ["POST"], resourceTypes: [] } }))).toBe(false);
    expect(run(rule({ ops, match: { urlPattern: "*", matchType: "glob", methods: [], resourceTypes: ["image"] } }))).toBe(false);
    expect(run(rule({ ops, match: { urlPattern: "*example.com*", matchType: "glob", methods: ["GET"], resourceTypes: ["xhr"] } }))).toBe(true);
  });
  it("a bad regex never matches and never throws", () => {
    const r = rule({ ops: [{ op: "set", header: "X", value: "1" }], match: { urlPattern: "(", matchType: "regex", methods: [], resourceTypes: [] } });
    expect(applyRules({}, compileRules([r], "request"), ctx, "request").changed).toBe(false);
  });
});

describe("operations", () => {
  const compiled = (rules: HeaderRule[], side: "request" | "response" = "request") => compileRules(rules, side);
  it("set replaces case-insensitively and keeps the new casing", () => {
    const out = applyRules({ "user-agent": "x" }, compiled([rule({ ops: [{ op: "set", header: "User-Agent", value: "bot" }] })]), ctx, "request");
    expect(out.headers).toEqual({ "User-Agent": "bot" });
  });
  it("append joins with a comma, remove deletes, optional value filter", () => {
    const rules = [rule({ ops: [{ op: "append", header: "Accept", value: "text/x" }, { op: "remove", header: "Cookie", value: "" }, { op: "remove", header: "X-Keep", value: "^no$" }] })];
    const out = applyRules({ Accept: "a/b", Cookie: "s=1", "X-Keep": "yes" }, compiled(rules), ctx, "request");
    expect(out.headers).toEqual({ Accept: "a/b, text/x", "X-Keep": "yes" });
  });
  it("later rules win and disabled rules are skipped", () => {
    const rules = [rule({ ops: [{ op: "set", header: "X", value: "1" }] }), rule({ ops: [{ op: "set", header: "X", value: "2" }] }), rule({ enabled: false, ops: [{ op: "set", header: "X", value: "3" }] })];
    expect(applyRules({}, compiled(rules), ctx, "request").headers).toEqual({ X: "2" });
  });
  it("response side uses arrays and appends a second Set-Cookie", () => {
    const rules = [rule({ side: "response", ops: [{ op: "append", header: "Set-Cookie", value: "a=1" }, { op: "set", header: "Access-Control-Allow-Origin", value: "*" }] })];
    const out = applyRules({ "set-cookie": ["z=9"] }, compiled(rules, "response"), ctx, "response");
    expect(out.headers).toEqual({ "set-cookie": ["z=9", "a=1"], "Access-Control-Allow-Origin": ["*"] });
  });
  it("does not mutate its input and reports unchanged", () => {
    const input = { A: "1" };
    const out = applyRules(input, [], ctx, "request");
    expect(out.changed).toBe(false);
    expect(out.headers).toBe(input);
  });
});

describe("validation and normalisation", () => {
  it("refuses forbidden and malformed headers", () => {
    expect(validateHeaderRule({ match: { urlPattern: "*" }, ops: [{ op: "set", header: "Host", value: "x" }] }).join()).toMatch(/managed by the browser/);
    expect(validateHeaderRule({ match: { urlPattern: "*" }, ops: [{ op: "set", header: "Bad Name", value: "x" }] }).join()).toMatch(/not a valid header name/);
    expect(validateHeaderRule({ match: { urlPattern: "(", matchType: "regex" }, ops: [{ op: "set", header: "X", value: "1" }] }).join()).toMatch(/regular expression/);
    expect(validateHeaderRule({ match: { urlPattern: "*" }, ops: [{ op: "set", header: "X-Ok", value: "1" }] })).toEqual([]);
  });
  it("normaliser drops forbidden ops and rules without ops", () => {
    expect(normalizeHeaderRule({ ops: [{ op: "set", header: "Content-Length", value: "1" }] })).toBeUndefined();
    const r = normalizeHeaderRule({ ops: [{ op: "set", header: "X-A", value: "1" }, { op: "set", header: "Host", value: "x" }], match: { methods: ["get", "TRACE"] } });
    expect(r?.ops).toHaveLength(1);
    expect(r?.match.methods).toEqual(["GET"]);
  });
  it("import/export round trips through the settings normaliser", () => {
    const r = rule({ name: "UA", ops: [{ op: "set", header: "User-Agent", value: "bot" }] });
    const parsed = JSON.parse(exportRules([r]));
    const settings = normalizeBrowserSettings({ headers: parsed.rules });
    expect(settings.headers[0]).toMatchObject({ name: "UA", side: "request", ops: [{ op: "set", header: "User-Agent", value: "bot" }] });
  });
});
