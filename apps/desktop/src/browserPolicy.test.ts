/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { cleanUserAgent, clampRect, isAllowedUrl, isForwardedShortcut, parseUserUrl, PopupGate } from "./browserPolicy";

describe("parseUserUrl", () => {
  it("accepts web addresses", () => {
    expect(parseUserUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(parseUserUrl("example.com")).toBe("https://example.com/");
    expect(parseUserUrl("localhost:3000")).toBe("http://localhost:3000/");
    expect(parseUserUrl("3000")).toBe("http://localhost:3000/");
    expect(parseUserUrl("  http://127.0.0.1:5173  ")).toBe("http://127.0.0.1:5173/");
  });
  it("refuses everything else", () => {
    for (const bad of ["javascript:alert(1)", "javascript:1", "JaVaScRiPt:alert(1)", "data:text/html,hi", "file:///C:/", "about:blank", "chrome://settings", "view-source:https://a.com", "blob:https://a.com/x", "ftp://a.com", "https://user:pw@a.com", "", "   ", 5, null, "http://" + "a".repeat(9000)]) {
      expect(parseUserUrl(bad), String(bad)).toBeNull();
    }
  });
});

describe("isAllowedUrl", () => {
  it("allows http(s) without credentials", () => {
    expect(isAllowedUrl("https://a.com/")).toBe(true);
    expect(isAllowedUrl("http://localhost:8080/x")).toBe(true);
    for (const bad of ["file:///C:/x", "javascript:alert(1)", "data:text/html,x", "https://u:p@a.com/", "about:blank", "not a url", "chrome://gpu"]) expect(isAllowedUrl(bad), bad).toBe(false);
  });
  it("lets sub-frames start blank", () => {
    expect(isAllowedUrl("about:blank", true)).toBe(true);
    expect(isAllowedUrl("about:srcdoc", true)).toBe(true);
    expect(isAllowedUrl("about:blank", false)).toBe(false);
    expect(isAllowedUrl("file:///x", true)).toBe(false);
  });
});

describe("helpers", () => {
  it("removes app tokens from the user agent", () => {
    expect(cleanUserAgent("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) opencursor-desktop/0.2.1 Chrome/140.0.0.0 Electron/45.0.0 Safari/537.36"))
      .toBe("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36");
  });
  it("clamps rectangles", () => {
    expect(clampRect({ x: 10.5, y: -5, width: 300, height: 200 })).toEqual({ x: 10.5, y: -5, width: 300, height: 200 });
    expect(clampRect({ x: 1e9, y: -1e9, width: -4, height: 1e9 })).toEqual({ x: 20000, y: -20000, width: 0, height: 20000 });
    for (const bad of [null, 5, {}, { x: NaN, y: 0, width: 1, height: 1 }, { x: 0, y: 0, width: "1", height: 1 }, { x: Infinity, y: 0, width: 1, height: 1 }]) expect(clampRect(bad)).toBeUndefined();
  });
});

describe("PopupGate", () => {
  it("needs a recent real input", () => {
    const gate = new PopupGate(1000, 3, 10_000);
    expect(gate.allow(5000)).toBe(false);
    gate.noteInput(5000);
    expect(gate.allow(5500)).toBe(true);
    expect(gate.allow(6500)).toBe(false);
  });
  it("limits how many tabs a page can open per period", () => {
    const gate = new PopupGate(1000, 2, 10_000);
    gate.noteInput(100);
    expect(gate.allow(110)).toBe(true);
    expect(gate.allow(120)).toBe(true);
    expect(gate.allow(130)).toBe(false);
    gate.noteInput(20_000);
    expect(gate.allow(20_010)).toBe(true);
  });
});

describe("isForwardedShortcut", () => {
  const key = (k: string, extra: Partial<Parameters<typeof isForwardedShortcut>[0]> = {}) => isForwardedShortcut({ type: "keyDown", key: k, control: true, meta: false, shift: false, alt: false, ...extra });
  it("forwards tab, dock and zoom shortcuts", () => {
    for (const k of ["t", "w", "Tab", "`", "\\", "=", "-", "0"]) expect(key(k), k).toBe(true);
    for (const k of ["D", "P", "F", "Tab", "|", "+"]) expect(key(k, { shift: true }), k).toBe(true);
    expect(key("F11", { control: false })).toBe(true);
  });
  it("leaves page keys, repeats and key-up alone", () => {
    for (const k of ["k", "b", "o", "c", "v", "a", "l", "r"]) expect(key(k), k).toBe(false);
    expect(key("w", { alt: true })).toBe(false);
    expect(key("w", { control: false })).toBe(false);
    expect(key("w", { isAutoRepeat: true })).toBe(false);
    expect(key("w", { type: "keyUp" })).toBe(false);
  });
});
