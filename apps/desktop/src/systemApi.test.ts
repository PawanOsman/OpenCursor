/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ ipcMain: { handle() {}, on() {} }, clipboard: {}, shell: {} }));
const { nextZoom } = await import("./systemApi");

describe("nextZoom", () => {
  it("steps by a tenth and stays between 50% and 200%", () => {
    expect(nextZoom(1, "in")).toBe(1.1);
    expect(nextZoom(1, "out")).toBe(0.9);
    expect(nextZoom(1.1, "in")).toBe(1.2);
    expect(nextZoom(2, "in")).toBe(2);
    expect(nextZoom(0.5, "out")).toBe(0.5);
    expect(nextZoom(1.7, "reset")).toBe(1);
  });
  it("does not accumulate floating point error", () => {
    let zoom = 1;
    for (let i = 0; i < 5; i++) zoom = nextZoom(zoom, "in");
    expect(zoom).toBe(1.5);
  });
});

describe("applyWindowAction", () => {
  const fake = (maximized = false) => {
    const state = { maximized, calls: [] as string[] };
    return { state, win: {
      minimize: () => { state.calls.push("minimize"); }, maximize: () => { state.calls.push("maximize"); state.maximized = true; },
      unmaximize: () => { state.calls.push("unmaximize"); state.maximized = false; }, isMaximized: () => state.maximized, close: () => { state.calls.push("close"); },
    } };
  };
  it("minimizes, toggles maximize/restore and closes the one window", async () => {
    const { applyWindowAction } = await import("./systemApi");
    const a = fake();
    expect(applyWindowAction(a.win, "minimize")).toEqual({ maximized: false });
    expect(applyWindowAction(a.win, "maximize")).toEqual({ maximized: true });
    expect(applyWindowAction(a.win, "maximize")).toEqual({ maximized: false });
    expect(applyWindowAction(a.win, "close")).toEqual({ maximized: false });
    expect(a.state.calls).toEqual(["minimize", "maximize", "unmaximize", "close"]);
  });
});
