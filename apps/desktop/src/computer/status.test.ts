/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { buildStatus, type StatusInputs } from "./status";

const base = (over: Partial<StatusInputs> = {}): StatusInputs => ({
  platform: "win32", driverName: "Windows SendInput helper", driver: { ready: true, elevated: false, dpi: true, sessionType: "win32" }, displays: 1,
  permissions: { screen: "n/a", accessibility: "n/a" }, shortcutRegistered: true, shortcut: "Ctrl+Alt+Shift+Backspace", running: false, ...over,
});

describe("buildStatus", () => {
  it("is available when the driver and capture are ready", () => {
    const s = buildStatus(base());
    expect(s.available).toBe(true);
    expect(s.reason).toBeUndefined();
    expect(s.capture.ready).toBe(true);
    expect(s.hints).toEqual([]);
  });
  it("is available while elevated and adds an explanatory hint (SPEC8b: elevated is no longer a refusal)", () => {
    const s = buildStatus(base({ driver: { ready: true, elevated: true, sessionType: "win32" } }));
    expect(s.available).toBe(true);
    expect(s.reason).toBeUndefined();
    expect(s.elevated).toBe(true);
    expect(s.hints.join(" ")).toMatch(/administrator/);
    expect(s.hints.join(" ")).toMatch(/non-elevated windows/);
  });
  it("gives platform hints when the driver is not ready", () => {
    expect(buildStatus(base({ driver: { ready: false, elevated: false, sessionType: "win32", detail: "boom" } })).hints.join(" ")).toMatch(/PowerShell/);
    const wl = buildStatus(base({ platform: "linux", driver: { ready: false, elevated: false, sessionType: "wayland", detail: "Wayland sessions are not supported" } }));
    expect(wl.available).toBe(false);
    expect(wl.hints.join(" ")).toMatch(/Wayland/);
    const x11 = buildStatus(base({ platform: "linux", driver: { ready: false, elevated: false, sessionType: "x11" } }));
    expect(x11.hints.join(" ")).toMatch(/xdotool/);
  });
  it("reports macOS permission problems", () => {
    const s = buildStatus(base({ platform: "darwin", permissions: { screen: "denied", accessibility: "denied" } }));
    expect(s.available).toBe(false);
    expect(s.capture.ready).toBe(false);
    expect(s.hints.join(" ")).toMatch(/Screen Recording/);
    expect(s.hints.join(" ")).toMatch(/Accessibility/);
  });
  it("reports missing displays, capture errors and an unregistrable shortcut during a run", () => {
    expect(buildStatus(base({ displays: 0 })).available).toBe(false);
    expect(buildStatus(base({ captureError: "empty" })).reason).toMatch(/empty/);
    expect(buildStatus(base({ shortcutRegistered: false, running: true })).hints.join(" ")).toMatch(/emergency shortcut/);
    expect(buildStatus(base({ shortcutRegistered: false, running: false })).hints).toEqual([]);
  });
});
