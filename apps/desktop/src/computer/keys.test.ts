/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { acceleratorKeys, canonicalKey, chordInsertsText, isForbiddenChord, KEYS, normalizeKeyList, parseChord, sameChord, winKey } from "./keys";

describe("parseChord", () => {
  it("normalises aliases and orders modifiers first", () => {
    expect(parseChord("Ctrl+Shift+T")).toEqual(["ctrl", "shift", "t"]);
    expect(parseChord("shift+control+a")).toEqual(["ctrl", "shift", "a"]);
    expect(parseChord("Return")).toEqual(["enter"]);
    expect(parseChord("Esc")).toEqual(["escape"]);
    expect(parseChord("alt+Left")).toEqual(["alt", "left"]);
    expect(parseChord("PgDn")).toEqual(["pagedown"]);
    expect(parseChord("ctrl+/")).toEqual(["ctrl", "slash"]);
  });
  it("de-duplicates repeated keys", () => {
    expect(parseChord("ctrl+ctrl+c")).toEqual(["ctrl", "c"]);
  });
  it("refuses Windows, Command and Super keys with an explanation", () => {
    for (const text of ["win+r", "Super+e", "cmd+space", "meta+l", "ctrl+windows"]) {
      expect(() => parseChord(text)).toThrowError(/not allowed/);
    }
    try { parseChord("win+r"); } catch (e) { expect((e as { code: string }).code).toBe("BLOCKED"); }
  });
  it("rejects unknown keys, empty parts and long chords", () => {
    expect(() => parseChord("ctrl+blorp")).toThrowError(/Unknown key/);
    expect(() => parseChord("ctrl++")).toThrowError(/Empty key/);
    expect(() => parseChord("")).toThrowError(/required/);
    expect(() => parseChord("a+b+c+d+e+f+g")).toThrowError(/At most/);
  });
});

describe("key tables", () => {
  it("covers letters, digits, F1..F24 and arrows with the right Windows codes", () => {
    expect(winKey("a").vk).toBe(0x41);
    expect(winKey("z").vk).toBe(0x5a);
    expect(winKey("0").vk).toBe(0x30);
    expect(winKey("9").vk).toBe(0x39);
    expect(winKey("f1").vk).toBe(0x70);
    expect(winKey("f12").vk).toBe(0x7b);
    expect(winKey("f24").vk).toBe(0x87);
    expect(winKey("enter").vk).toBe(0x0d);
    expect(winKey("left").ext).toBe(true);
    expect(winKey("a").ext).toBe(false);
  });
  it("has unique names and a mac code, or -1, for every key", () => {
    expect(KEYS.size).toBeGreaterThan(110);
    for (const def of KEYS.values()) { expect(Number.isInteger(def.mac)).toBe(true); expect(def.xk.length).toBeGreaterThan(0); }
  });
  it("ANSI letter codes on macOS", () => {
    expect(winKey("a").mac).toBe(0);
    expect(winKey("s").mac).toBe(1);
    expect(winKey("q").mac).toBe(12);
    expect(winKey("enter").mac).toBe(36);
  });
});

describe("normalizeKeyList and chord comparisons", () => {
  it("validates lists coming from the core", () => {
    expect(normalizeKeyList(["Control", "S"])).toEqual(["ctrl", "s"]);
    expect(() => normalizeKeyList([])).toThrowError(/Between 1/);
    expect(() => normalizeKeyList(["meta", "a"])).toThrowError(/not allowed/);
  });
  it("compares chords regardless of order", () => {
    expect(sameChord(["ctrl", "alt", "shift", "backspace"], ["backspace", "shift", "alt", "ctrl"])).toBe(true);
    expect(sameChord(["ctrl", "a"], ["ctrl", "b"])).toBe(false);
  });
  it("turns an Electron accelerator into canonical keys", () => {
    expect(acceleratorKeys("Ctrl+Alt+Shift+Backspace")).toEqual(["ctrl", "alt", "shift", "backspace"]);
    expect(acceleratorKeys("CommandOrControl+Shift+X")).toEqual(["ctrl", "shift", "x"]);
    expect(acceleratorKeys("Ctrl+Bogus")).toBeUndefined();
  });
});

describe("chordInsertsText (the password-field guard applies to every chord that can put text in a field)", () => {
  it("covers printable keys, punctuation, the numpad, space and the paste chords", () => {
    for (const chord of ["a", "7", "shift+a", "ctrl+v", "ctrl+shift+v", "shift+insert", "space", "shift+space", "minus", "shift+equal", "semicolon", "slash", "backtick", "lbracket", "quote", "numpad5", "add", "multiply", "decimal", "divide", "subtract"]) {
      expect(chordInsertsText(parseChord(chord)), chord).toBe(true);
    }
    // a chord with the Windows / Command key as a modifier is parsed with allowMeta: cmd+v is meta+v
    expect(chordInsertsText(normalizeKeyList(["cmd", "v"], { allowMeta: true }))).toBe(true);
  });
  it("is false for navigation, function keys, modifiers alone and ctrl+insert (copy)", () => {
    for (const chord of ["enter", "tab", "escape", "backspace", "delete", "left", "alt+left", "home", "pagedown", "f5", "ctrl+f5", "insert", "ctrl+insert", "ctrl", "shift", "alt+tab", "capslock", "volumeup"]) {
      expect(chordInsertsText(parseChord(chord)), chord).toBe(false);
    }
  });
});

describe("isForbiddenChord", () => {
  it("refuses the configured emergency shortcut, Ctrl+Alt+Delete and Task Manager", () => {
    expect(isForbiddenChord(["ctrl", "alt", "shift", "backspace"], "Ctrl+Alt+Shift+Backspace")).toMatch(/emergency/);
    expect(isForbiddenChord(["ctrl", "alt", "delete"], "Ctrl+Alt+Shift+Backspace")).toMatch(/Ctrl\+Alt\+Delete/);
    expect(isForbiddenChord(["ctrl", "shift", "escape"], "Ctrl+Alt+Shift+Backspace")).toMatch(/Task Manager/);
    expect(isForbiddenChord(["ctrl", "c"], "Ctrl+Alt+Shift+Backspace")).toBeUndefined();
  });
  it("refuses launcher chords: Start menu, run dialogs, the window menu and terminal launchers", () => {
    for (const chord of ["ctrl+esc", "alt+f2", "alt+space", "alt+f1", "ctrl+alt+t"]) {
      expect(isForbiddenChord(parseChord(chord), "Ctrl+Alt+Shift+Backspace"), chord).toBeDefined();
    }
    expect(isForbiddenChord(parseChord("alt+tab"), "Ctrl+Alt+Shift+Backspace")).toBeUndefined();
  });
  it("canonicalKey handles punctuation aliases", () => {
    expect(canonicalKey("-")).toBe("minus");
    expect(canonicalKey("`")).toBe("backtick");
    expect(canonicalKey("Spacebar")).toBe("space");
  });
});
