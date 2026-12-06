/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { parseKeys } from "./keys";

const EMERGENCY = "Ctrl+Alt+Shift+Backspace";
const fails = (text: string, options?: Parameters<typeof parseKeys>[2]) => { try { parseKeys(text, EMERGENCY, options); } catch (error) { return (error as { code: string }).code; } return undefined; };

describe("chord guards", () => {
  it("refuses the Windows / Command key by default under every alias", () => {
    for (const text of ["win+r", "super+e", "cmd+space", "meta+l", "windows+d", "lwin+r", "command+q"]) expect(fails(text), text).toBe("BLOCKED");
  });
  it("accepts it as 'meta' when allowed", () => {
    expect(parseKeys("win+r", EMERGENCY, { allowMeta: true }).keys).toEqual(["meta", "r"]);
    expect(parseKeys("ctrl+super+d", EMERGENCY, { allowMeta: true }).keys).toEqual(["ctrl", "meta", "d"]);
    expect(parseKeys("cmd+space", EMERGENCY, { allowMeta: true }).keys).toEqual(["meta", "space"]);
  });
  it("refuses OS-level chords by default and accepts them when allowed", () => {
    for (const text of ["ctrl+alt+delete", "ctrl+escape", "ctrl+shift+esc", "alt+f1", "alt+f2", "alt+space", "ctrl+alt+t"]) {
      expect(fails(text), text).toBe("BLOCKED");
      expect(fails(text, { allowDangerous: true }), text).toBeUndefined();
    }
  });
  it("the two guards are independent", () => {
    expect(fails("win+r", { allowDangerous: true })).toBe("BLOCKED");
    expect(fails("ctrl+escape", { allowMeta: true })).toBe("BLOCKED");
  });
  it("the emergency-stop chord is refused whatever the guards say", () => {
    expect(fails("ctrl+alt+shift+backspace", { allowMeta: true, allowDangerous: true })).toBe("BLOCKED");
  });
  it("Alt+F4 is always parsed and flagged so the resolver can decide", () => {
    expect(parseKeys("alt+f4", EMERGENCY).closesWindow).toBe(true);
    expect(parseKeys("alt+f4", EMERGENCY, { allowDangerous: true, allowMeta: true }).closesWindow).toBe(true);
  });
});
