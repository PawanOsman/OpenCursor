/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { chordEvents, keyDef, modifierMask, MOD, parseChord } from "./keys";

describe("parseChord", () => {
  it("parses named keys", () => {
    expect(parseChord("Enter").main).toMatchObject({ key: "Enter", keyCode: 13 });
    expect(parseChord("ArrowDown").main.keyCode).toBe(40);
    expect(parseChord("f5").main).toMatchObject({ key: "F5", keyCode: 116 });
  });
  it("parses chords with modifiers", () => {
    const c = parseChord("Control+Shift+P");
    expect(c.modifiers).toBe(MOD.Control | MOD.Shift);
    expect(c.main).toMatchObject({ key: "P", code: "KeyP", text: undefined });
    expect(c.pressed.map(k => k.key)).toEqual(["Control", "Shift"]);
  });
  it("supports a plus key and a lone modifier", () => {
    expect(parseChord("Control++").main.key).toBe("+");
    expect(parseChord("Shift").modifiers).toBe(MOD.Shift);
  });
  it("types a character with text when unmodified", () => {
    expect(parseChord("a").main.text).toBe("a");
    expect(parseChord("Shift+a").main.text).toBe("A");
  });
  it("explains unknown keys and modifiers", () => {
    expect(() => parseChord("Hyper+X")).toThrow(/unknown modifier/);
    expect(() => keyDef("Banana")).toThrow(/unknown key/);
    expect(() => parseChord("")).toThrow(/required/);
  });
});

describe("chordEvents", () => {
  it("presses modifiers first and releases them last", () => {
    const events = chordEvents(parseChord("Control+A"));
    expect(events.map(e => `${e.type}:${e.key}`)).toEqual(["rawKeyDown:Control", "rawKeyDown:A", "keyUp:A", "keyUp:Control"]);
    expect(events[1].modifiers).toBe(MOD.Control);
    expect(events[3].modifiers).toBe(0);
  });
  it("sends text for plain keys", () => {
    const events = chordEvents(parseChord("Enter"));
    expect(events[0]).toMatchObject({ type: "keyDown", text: "\r" });
  });
});

describe("modifierMask", () => {
  it("combines names", () => { expect(modifierMask(["Shift", "alt"])).toBe(MOD.Shift | MOD.Alt); });
});
