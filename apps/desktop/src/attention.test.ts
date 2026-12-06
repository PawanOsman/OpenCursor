/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import { Attention, dotBitmap, type AttentionWindow } from "./attention";

function fakeWindow(focused: boolean) {
  const handlers: Array<() => void> = [];
  const win = {
    focused, minimized: false, destroyed: false,
    isDestroyed: () => win.destroyed, isFocused: () => win.focused, isMinimized: () => win.minimized,
    flashFrame: vi.fn(), setOverlayIcon: vi.fn(), on: (_event: "focus", fn: () => void) => { handlers.push(fn); },
    focus() { win.focused = true; for (const fn of handlers) fn(); },
  };
  return win as typeof win & AttentionWindow;
}

describe("Attention", () => {
  it("flashes the taskbar button and sets the dot while the window is not focused", () => {
    const win = fakeWindow(false);
    const badge = vi.fn();
    const attention = new Attention(() => win, { overlay: () => "dot", badge });
    attention.attach();
    expect(attention.signal("finished")).toBe(true);
    expect(win.flashFrame).toHaveBeenCalledWith(true);
    expect(win.setOverlayIcon).toHaveBeenCalledWith("dot", "OpenCursor finished");
    expect(badge).toHaveBeenLastCalledWith(1);
    attention.signal("approval");
    expect(badge).toHaveBeenLastCalledWith(2);
  });

  it("does nothing while the user is looking at the window", () => {
    const win = fakeWindow(true);
    const attention = new Attention(() => win, { overlay: () => "dot" });
    expect(attention.signal("finished")).toBe(false);
    expect(win.flashFrame).not.toHaveBeenCalled();
  });

  it("signals for a focused but minimized window", () => {
    const win = fakeWindow(true);
    win.minimized = true;
    expect(new Attention(() => win).signal("question")).toBe(true);
  });

  it("clears the flash and the dot when the window is focused", () => {
    const win = fakeWindow(false);
    const badge = vi.fn();
    const attention = new Attention(() => win, { overlay: () => "dot", badge });
    attention.attach();
    attention.signal("finished");
    win.focus();
    expect(win.flashFrame).toHaveBeenLastCalledWith(false);
    expect(win.setOverlayIcon).toHaveBeenLastCalledWith(null, "");
    expect(badge).toHaveBeenLastCalledWith(0);
    expect(attention.count).toBe(0);
  });

  it("survives a destroyed or missing window", () => {
    const win = fakeWindow(false);
    win.destroyed = true;
    expect(new Attention(() => win).signal()).toBe(false);
    expect(new Attention(() => undefined).signal()).toBe(false);
  });
});

describe("dotBitmap", () => {
  it("is a square BGRA image with an opaque centre and transparent corners", () => {
    const size = 16;
    const bitmap = dotBitmap(size, { r: 255, g: 0, b: 0 });
    expect(bitmap.length).toBe(size * size * 4);
    const centre = (8 * size + 8) * 4;
    expect([bitmap[centre], bitmap[centre + 1], bitmap[centre + 2], bitmap[centre + 3]]).toEqual([0, 0, 255, 255]);
    expect(bitmap[3]).toBe(0);
  });
});
