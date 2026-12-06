/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { canonicalAccelerator, forbiddenChordReason, parseKeys, parseModifiers } from "./keys";
import { ComputerError } from "./types";

const refuses = (text: unknown, code: string, emergency?: string) => {
  try { parseKeys(text, emergency); } catch (error) {
    expect(error).toBeInstanceOf(ComputerError);
    expect((error as ComputerError).code).toBe(code);
    expect((error as ComputerError).message.startsWith("error:")).toBe(true);
    return;
  }
  throw new Error(`expected ${String(text)} to be refused`);
};

describe("parseKeys", () => {
  it("normalises aliases and orders modifiers first", () => {
    expect(parseKeys("Control+Shift+T").keys).toEqual(["ctrl", "shift", "t"]);
    expect(parseKeys("T+shift+ctrl").keys).toEqual(["ctrl", "shift", "t"]);
    expect(parseKeys("Return").keys).toEqual(["enter"]);
    expect(parseKeys("Esc").keys).toEqual(["escape"]);
    expect(parseKeys("alt+Left").keys).toEqual(["alt", "left"]);
    expect(parseKeys("ctrl+ArrowDown").keys).toEqual(["ctrl", "down"]);
    expect(parseKeys("Option+Del").keys).toEqual(["alt", "delete"]);
    expect(parseKeys("ctrl+Minus").keys).toEqual(["ctrl", "-"]);
    expect(parseKeys("f12").keys).toEqual(["f12"]);
    expect(parseKeys("F24").keys).toEqual(["f24"]);
  });
  it("de-duplicates repeated keys and reports modifiers", () => {
    const chord = parseKeys("ctrl+ctrl+a");
    expect(chord.keys).toEqual(["ctrl", "a"]);
    expect(chord.modifiers).toEqual(["ctrl"]);
    expect(chord.closesWindow).toBe(false);
  });
  it("refuses the Windows / Command / Super keys because launchers bypass the Shell policy", () => {
    for (const key of ["win+r", "Super+space", "meta+a", "cmd+space", "Command+Tab", "ctrl+Windows", "cmdorctrl+c"]) refuses(key, "BLOCKED");
  });
  it("refuses Ctrl+Alt+Delete in any order and case", () => {
    refuses("ctrl+alt+delete", "BLOCKED");
    refuses("Delete+Alt+Control", "BLOCKED");
  });
  it("flags Alt+F4 so the policy can restrict it", () => {
    expect(parseKeys("alt+F4").closesWindow).toBe(true);
    expect(parseKeys("alt+f3").closesWindow).toBe(false);
  });
  it("refuses the configured emergency shortcut however it is spelled", () => {
    refuses("ctrl+alt+shift+backspace", "BLOCKED", "Ctrl+Alt+Shift+Backspace");
    refuses("Backspace+Shift+Alt+Control", "BLOCKED", "Ctrl+Alt+Shift+Backspace");
    refuses("ctrl+alt+shift+F9", "BLOCKED", "CommandOrControl+Alt+Shift+F9");
    expect(parseKeys("ctrl+alt+shift+backspace", "Ctrl+Alt+Shift+F9").keys).toHaveLength(4);
  });
  it("validates malformed chords", () => {
    refuses("", "BAD_ARGUMENT");
    refuses("   ", "BAD_ARGUMENT");
    refuses(undefined, "BAD_ARGUMENT");
    refuses(42, "BAD_ARGUMENT");
    refuses("ctrl++", "BAD_ARGUMENT");
    refuses("+a", "BAD_ARGUMENT");
    refuses("f25", "BAD_ARGUMENT");
    refuses("f0", "BAD_ARGUMENT");
    refuses("banana", "BAD_ARGUMENT");
    refuses("ctrl+shift+alt+a+b+c+d", "BAD_ARGUMENT");
    refuses("a".repeat(100), "BAD_ARGUMENT");
  });
  it("accepts at most six keys", () => {
    expect(parseKeys("ctrl+alt+shift+a+b+c").keys).toHaveLength(6);
    refuses("ctrl+alt+shift+a+b+c+d", "BAD_ARGUMENT");
  });
});

describe("launcher chords", () => {
  it("refuses every chord that opens a launcher, the window menu, a terminal or Task Manager", () => {
    for (const chord of ["ctrl+esc", "Control+Escape", "escape+ctrl", "ctrl+shift+esc", "ctrl+alt+esc", "alt+f2", "alt+F1", "alt+space", "Alt+Spacebar", "ctrl+alt+t", "ctrl+alt+delete", "win+r", "cmd+space", "super"]) {
      expect(() => parseKeys(chord), chord).toThrowError(/^error:/);
    }
  });
  it("shares one list with the desktop host (forbiddenChordReason works on canonical key names in any order)", () => {
    expect(forbiddenChordReason(["escape", "ctrl"])).toMatch(/Start menu|Task Manager/);
    expect(forbiddenChordReason(["space", "alt"])).toBeDefined();
    expect(forbiddenChordReason(["f2", "alt"])).toBeDefined();
    expect(forbiddenChordReason(["t", "alt", "ctrl"])).toBeDefined();
    expect(forbiddenChordReason(["ctrl", "s"])).toBeUndefined();
    expect(forbiddenChordReason(["escape"])).toBeUndefined();
    expect(forbiddenChordReason(["alt", "tab"])).toBeUndefined();
    expect(forbiddenChordReason(["alt", "f4"])).toBeUndefined();
  });
});

describe("parseModifiers", () => {
  it("allows only ctrl, shift and alt", () => {
    expect(parseModifiers(undefined)).toEqual([]);
    expect(parseModifiers("")).toEqual([]);
    expect(parseModifiers("shift")).toEqual(["shift"]);
    expect(parseModifiers("shift+ctrl")).toEqual(["ctrl", "shift"]);
    expect(() => parseModifiers("ctrl+a")).toThrow(/only ctrl, shift and alt/);
    expect(() => parseModifiers("enter")).toThrow(ComputerError);
    expect(() => parseModifiers("win")).toThrow(ComputerError);
    expect(() => parseModifiers(5)).toThrow(ComputerError);
  });
});

describe("canonicalAccelerator", () => {
  it("is order and alias insensitive", () => {
    expect(canonicalAccelerator("Ctrl+Alt+Shift+Backspace")).toBe(canonicalAccelerator("Shift+Control+Alt+BackSpace"));
    expect(canonicalAccelerator("CommandOrControl+K")).toBe(canonicalAccelerator("ctrl+k"));
  });
});
