/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { describeComputerAction } from "../../shared/computerPresentation";
import { auditSummary, describeDisplays, describeScreen, describeTarget, describeView, describeWindowList, describeWindows, pastLabel } from "./format";
import { DEFAULT_BLOCKED_APPS, type ComputerCapture, type ComputerView, type ComputerWindowInfo } from "./types";

const win = (id: string, app: string, title: string, extra: Partial<ComputerWindowInfo> = {}): ComputerWindowInfo =>
  ({ id, pid: 1, app, title, bounds: { x: 1, y: 2, width: 3, height: 4 }, focused: false, minimized: false, ...extra });
const view: ComputerView = { viewId: "v", displayId: "1", origin: { x: 0, y: 0 }, physical: { width: 1920, height: 1080 }, image: { width: 1280, height: 720 }, epoch: 1 };

describe("describeComputerAction", () => {
  it("handles every action and partial streamed input without throwing", () => {
    expect(describeComputerAction({ action: "left_click", coordinate: [412, 300] })).toBe("Click (412, 300)");
    expect(describeComputerAction({ action: "left_click" })).toBe("Click");
    expect(describeComputerAction({ action: "left_click_drag", start_coordinate: [1, 2], coordinate: [3, 4] })).toBe("Drag (1, 2) to (3, 4)");
    expect(describeComputerAction({ action: "scroll", coordinate: [5, 6] })).toBe("Scroll down 3 (5, 6)");
    expect(describeComputerAction({ action: "type", text: "hi" })).toBe('Type "hi"');
    expect(describeComputerAction({ action: "type", text: "x".repeat(41) })).toBe("Type 41 characters");
    expect(describeComputerAction({ action: "key", text: "ctrl+s" })).toBe("Press ctrl+s");
    expect(describeComputerAction({ action: "hold_key", text: "a", duration: 2 })).toBe("Hold a 2s");
    expect(describeComputerAction({ action: "wait" })).toBe("Wait 1s");
    expect(describeComputerAction({ action: "write_clipboard", text: "secret" })).toBe("Write clipboard (6 characters)");
    expect(describeComputerAction({ action: "open_application", app: "Notepad" })).toBe("Open Notepad");
    expect(describeComputerAction({})).toBe("Computer");
    expect(describeComputerAction(undefined)).toBe("Computer");
    expect(describeComputerAction({ action: "screenshot", region: [0, 0, 1, 1] })).toBe("Screenshot (region)");
  });
});

describe("pastLabel", () => {
  it("uses the past tense", () => {
    expect(pastLabel({ action: "left_click", coordinate: [412, 300] })).toBe("Clicked (412, 300)");
    expect(pastLabel({ action: "right_click", coordinate: [1, 2] })).toBe("Right-clicked (1, 2)");
    expect(pastLabel({ action: "double_click", coordinate: [1, 2] })).toBe("Double-clicked (1, 2)");
    expect(pastLabel({ action: "mouse_move", coordinate: [1, 2] })).toBe("Moved to (1, 2)");
    expect(pastLabel({ action: "left_click_drag", start_coordinate: [1, 2], coordinate: [3, 4] })).toBe("Dragged (1, 2) to (3, 4)");
    expect(pastLabel({ action: "scroll", scroll_direction: "up", scroll_amount: 5, coordinate: [1, 1] })).toBe("Scrolled up 5 (1, 1)");
    expect(pastLabel({ action: "key", text: "enter" })).toBe("Pressed enter");
    expect(pastLabel({ action: "wait", duration: 2 })).toBe("Waited 2s");
    expect(pastLabel({ action: "screenshot" })).toBe("Screenshot");
    expect(pastLabel({ action: "zoom" })).toBe("Zoomed");
    expect(pastLabel({ action: "open_application", app: "Calc" })).toBe("Opened Calc");
  });
  it("never includes typed text", () => {
    expect(pastLabel({ action: "type", text: "hunter2" })).toBe("Typed 7 characters");
  });
});

describe("auditSummary", () => {
  it("redacts typed text unless logging is enabled, and never for password fields", () => {
    expect(auditSummary({ action: "type", text: "hunter2" }, false)).toBe("Type [7 chars]");
    expect(auditSummary({ action: "type", text: "hunter2" }, true)).toBe('Type "hunter2"');
    expect(auditSummary({ action: "type", text: "hunter2" }, true, true)).toBe("Type [7 chars]");
    expect(auditSummary({ action: "type", text: "x".repeat(500) }, true)).toHaveLength('Type ""'.length + 200);
    expect(auditSummary({ action: "left_click", coordinate: [1, 2] }, false)).toBe("Click (1, 2)");
  });
});

describe("screen descriptions", () => {
  it("states the scale only when the screenshot is downscaled", () => {
    expect(describeView(view)).toBe("display 1 1920x1080 shown as 1280x720 (x1.5)");
    expect(describeView({ ...view, physical: { width: 800, height: 600 }, image: { width: 800, height: 600 } })).toBe("display 1 800x600");
    expect(describeView({ ...view, physical: { width: 2560, height: 1440 }, image: { width: 1280, height: 720 } })).toContain("(x2)");
    expect(describeView({ ...view, physical: { width: 1366, height: 768 }, image: { width: 1280, height: 720 } })).toContain("(x1.07)");
  });
  it("lists visible, non-blocked windows, clips titles and caps the count", () => {
    const windows = [
      win("1", "notepad.exe", "Untitled", { focused: true }),
      win("2", "1password.exe", "Vault"),
      win("3", "calc.exe", "Calc", { minimized: true }),
      ...Array.from({ length: 20 }, (_, i) => win(`w${i}`, "app.exe", "T".repeat(200))),
    ];
    const text = describeWindows(windows, DEFAULT_BLOCKED_APPS);
    expect(text).toContain("[1] Untitled (notepad.exe) 1,2,3,4 focused");
    expect(text).not.toContain("Vault");
    expect(text).not.toContain("Calc");
    expect(text.split("; ")).toHaveLength(12);
    expect(text).toContain(`${"T".repeat(79)}…`);
    expect(describeWindows([], [])).toBe("none");
  });
  it("describes a capture including the cursor, the active window and masked windows", () => {
    const capture: ComputerCapture = { view, image: { mime: "image/jpeg", base64: "x", width: 1280, height: 720 }, windows: [win("1", "notepad.exe", "Doc", { focused: true })], cursor: { x: 3, y: 4 }, masked: 2 };
    const text = describeScreen(capture, []);
    expect(text).toContain("Screen: display 1");
    expect(text).toContain("Cursor (3, 4).");
    expect(text).toContain('Active window: "Doc" (notepad.exe).');
    expect(text).toContain("2 protected window(s) are hidden");
    const zoom = describeScreen({ ...capture, view: undefined }, []);
    expect(zoom).toContain("Zoomed image 1280x720; coordinates still refer to the latest screenshot.");
  });
  it("describes targets, displays and window lists", () => {
    expect(describeTarget(undefined)).toBe("an unknown window");
    expect(describeTarget({ app: "a.exe", title: "" })).toBe("a.exe");
    expect(describeTarget({ app: "a.exe", title: "T" })).toBe('"T" (a.exe)');
    expect(describeDisplays([])).toBe("No displays found.");
    expect(describeDisplays([{ id: "9", index: 1, name: "Main", primary: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1.25 }])).toBe("1. id 9 (primary) Main 1920x1080 at 0,0 scale 1.25");
    expect(describeWindowList([], [])).toBe("No windows found.");
    expect(describeWindowList([win("1", "a", "t", { minimized: true })], [])).toBe("[1] t (a) minimized");
  });
});
