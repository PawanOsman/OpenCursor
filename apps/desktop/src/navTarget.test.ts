/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { deltaForAppCommand, deltaForSwipe, rectContains, resolveNavTarget } from "./navTarget";

const base = { paneHovered: false, paneFocused: false, pointerInWindow: true, paneCanStep: true };

describe("mouse side button routing", () => {
  it("maps Windows app commands and macOS swipes to a direction", () => {
    expect(deltaForAppCommand("browser-backward")).toBe(-1);
    expect(deltaForAppCommand("browser-forward")).toBe(1);
    expect(deltaForAppCommand("media-play")).toBeUndefined();
    expect(deltaForSwipe("left")).toBe(-1);
    expect(deltaForSwipe("right")).toBe(1);
    expect(deltaForSwipe("up")).toBeUndefined();
  });

  it("steps the hovered browser pane when its page can step", () => {
    expect(resolveNavTarget({ ...base, paneHovered: true })).toBe("pane");
  });

  it("falls back to the app history when the hovered pane has nothing to step to", () => {
    expect(resolveNavTarget({ ...base, paneHovered: true, paneCanStep: false })).toBe("app");
  });

  it("uses the app history when the pointer is over the app UI, even if the pane has focus", () => {
    expect(resolveNavTarget({ ...base, paneFocused: true })).toBe("app");
    expect(resolveNavTarget(base)).toBe("app");
  });

  it("uses a focused pane only when the pointer is outside the window", () => {
    expect(resolveNavTarget({ ...base, paneFocused: true, pointerInWindow: false })).toBe("pane");
    expect(resolveNavTarget({ ...base, paneFocused: true, pointerInWindow: false, paneCanStep: false })).toBe("app");
  });

  it("tests points against rectangles with an exclusive far edge", () => {
    const r = { x: 10, y: 10, width: 20, height: 20 };
    expect(rectContains(r, { x: 10, y: 10 })).toBe(true);
    expect(rectContains(r, { x: 29, y: 29 })).toBe(true);
    expect(rectContains(r, { x: 30, y: 15 })).toBe(false);
    expect(rectContains(r, { x: 9, y: 15 })).toBe(false);
  });
});
