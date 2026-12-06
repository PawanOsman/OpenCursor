/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.resetModules(); localStorage.clear(); delete (window as { desktop?: unknown }).desktop; });

describe("shared UI preferences", () => {
  it("reads what the host holds, and migrates local entries the host lacks", async () => {
    const stored: Record<string, unknown> = { "sidebar.v2": { groupBy: "date" } };
    const set = vi.fn(async (name: string, value: unknown) => { stored[name] = value; });
    (window as { desktop?: unknown }).desktop = { prefs: { all: async () => ({ ...stored }), set } };
    localStorage.setItem("oc.desktop.sidebar.v2.v1", JSON.stringify({ groupBy: "folder" }));
    localStorage.setItem("oc.desktop.dock.v1", JSON.stringify({ open: true }));
    const { hydrateStored, readStored } = await import("./storage");
    await hydrateStored();
    expect(readStored("sidebar.v2", null)).toEqual({ groupBy: "date" });
    expect(readStored("dock", null)).toEqual({ open: true });
    expect(set).toHaveBeenCalledWith("dock", { open: true });
    expect(set).not.toHaveBeenCalledWith("sidebar.v2", expect.anything());
  });
  it("writes through to the host", async () => {
    const set = vi.fn(async () => undefined);
    (window as { desktop?: unknown }).desktop = { prefs: { all: async () => ({}), set } };
    const { hydrateStored, writeStored, readStored } = await import("./storage");
    await hydrateStored();
    writeStored("terminal", { size: 14 });
    expect(set).toHaveBeenCalledWith("terminal", { size: 14 });
    expect(readStored("terminal", null)).toEqual({ size: 14 });
  });
  it("falls back to localStorage when the host cannot be reached", async () => {
    (window as { desktop?: unknown }).desktop = { prefs: { all: async () => { throw new Error("[INACTIVE]"); }, set: async () => undefined } };
    localStorage.setItem("oc.desktop.terminal.v1", JSON.stringify({ size: 12 }));
    const { hydrateStored, readStored } = await import("./storage");
    await hydrateStored();
    expect(readStored("terminal", null)).toEqual({ size: 12 });
  });
});
