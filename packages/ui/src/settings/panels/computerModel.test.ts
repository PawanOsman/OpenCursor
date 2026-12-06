/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { COMPUTER_LIMITS, DEFAULT_COMPUTER_USE, type ComputerHostStatus } from "@opencursor/core/agent/computer/types";
import { acceleratorFromKey, addPatterns, boundAudit, clampNumeric, formatAuditTime, fullAccessActive, isDefaultBlockedList, modeChange, needsFullAccessConfirm, parsePatterns, permissionCounts, permissionGroups, resetPolicies, resolvedConfig, safePreview, statusHints, statusRows, uacManaged, uacNeedsConfirm, uacSelectable } from "./computerModel";

const key = (init: Partial<{ key: string; code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }>) =>
  ({ key: "a", code: "KeyA", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...init });

function status(over: Partial<ComputerHostStatus> = {}): ComputerHostStatus {
  return {
    available: true, platform: "win32", driver: { name: "SendInput helper", ready: true }, capture: { ready: true },
    permissions: { screen: "n/a", accessibility: "n/a" }, elevated: false, displays: 1, shortcutRegistered: false, running: false, hints: [], ...over,
  };
}

describe("clampNumeric", () => {
  it("clamps into the documented range and rounds", () => {
    expect(clampNumeric("maxEdge", "99999", 1280)).toBe(COMPUTER_LIMITS.maxEdge[1]);
    expect(clampNumeric("maxEdge", "10", 1280)).toBe(COMPUTER_LIMITS.maxEdge[0]);
    expect(clampNumeric("quality", "70.6", 50)).toBe(71);
    expect(clampNumeric("stepDelayMs", "-5", 400)).toBe(0);
    expect(clampNumeric("maxActionsPerRun", "5000", 100)).toBe(1000);
  });
  it("keeps the current value for empty or invalid text", () => {
    expect(clampNumeric("quality", "", 70)).toBe(70);
    expect(clampNumeric("quality", "abc", 70)).toBe(70);
    expect(clampNumeric("quality", "Infinity", 70)).toBe(70);
  });
});

describe("pattern lists", () => {
  it("splits on commas and newlines, trims, and drops blanks and duplicates (case-insensitive)", () => {
    expect(parsePatterns(" notepad.exe, title:*Invoice* \n\n Notepad.exe ,calc", ["CALC"])).toEqual(["notepad.exe", "title:*Invoice*"]);
  });
  it("never grows beyond the list cap", () => {
    const full = Array.from({ length: COMPUTER_LIMITS.listEntries - 1 }, (_, index) => `app${index}`);
    expect(addPatterns(full, "a, b, c")).toHaveLength(COMPUTER_LIMITS.listEntries);
  });
  it("recognises the default blocked list", () => {
    expect(isDefaultBlockedList(DEFAULT_COMPUTER_USE.blockedApps)).toBe(true);
    expect(isDefaultBlockedList(["keepass"])).toBe(false);
  });
});

describe("acceleratorFromKey", () => {
  it("builds an Electron accelerator in a stable modifier order", () => {
    expect(acceleratorFromKey(key({ key: "Backspace", code: "Backspace", shiftKey: true, altKey: true, ctrlKey: true }))).toEqual({ ok: true, accelerator: "Ctrl+Alt+Shift+Backspace" });
    expect(acceleratorFromKey(key({ key: "Å", code: "KeyQ", ctrlKey: true, altKey: true }))).toEqual({ ok: true, accelerator: "Ctrl+Alt+Q" });
    expect(acceleratorFromKey(key({ key: "F12", code: "F12", ctrlKey: true }))).toEqual({ ok: true, accelerator: "Ctrl+F12" });
    expect(acceleratorFromKey(key({ key: "ArrowUp", code: "ArrowUp", altKey: true }))).toEqual({ ok: true, accelerator: "Alt+Up" });
  });
  it("waits while only modifiers are held and requires Ctrl or Alt", () => {
    expect(acceleratorFromKey(key({ key: "Control", code: "ControlLeft", ctrlKey: true }))).toEqual({ ok: false });
    expect(acceleratorFromKey(key({ key: "a", shiftKey: true })).ok).toBe(false);
    expect((acceleratorFromKey(key({ key: "a", shiftKey: true })) as { hint?: string }).hint).toMatch(/Ctrl or Alt/);
  });
  it("rejects the Windows and Command keys and unsupported keys", () => {
    expect((acceleratorFromKey(key({ metaKey: true, ctrlKey: true })) as { hint?: string }).hint).toMatch(/Windows/);
    expect(acceleratorFromKey(key({ key: "Dead", code: "", ctrlKey: true })).ok).toBe(false);
  });
});

describe("status presentation", () => {
  it("lists driver, capture and privilege rows with tones", () => {
    const rows = statusRows(status({ elevated: true, driver: { name: "SendInput helper", ready: false, detail: "restarted once" } }));
    expect(rows.find((row) => row.label === "Input driver")).toMatchObject({ tone: "bad", value: expect.stringContaining("not ready") });
    // SPEC8b: elevated is a warning (non-elevated windows still work), not a hard refusal.
    expect(rows.find((row) => row.label === "Privileges")?.tone).toBe("warn");
    expect(rows.find((row) => row.label === "Privileges")?.value).not.toMatch(/refused/);
    expect(rows.some((row) => row.label.includes("permission"))).toBe(false);
  });
  it("shows permission rows only where they apply", () => {
    const rows = statusRows(status({ platform: "darwin", permissions: { screen: "denied", accessibility: "unknown" } }));
    expect(rows.find((row) => row.label.startsWith("Screen recording"))).toMatchObject({ value: "Not granted", tone: "bad" });
    expect(rows.find((row) => row.label.startsWith("Accessibility"))?.tone).toBe("warn");
  });
  it("gives plain platform hints and de-duplicates the host's own", () => {
    expect(statusHints(status({ elevated: true }))[0]).toMatch(/administrator/);
    expect(statusHints(status({ platform: "darwin", permissions: { screen: "denied", accessibility: "denied" } })).join(" ")).toMatch(/Screen Recording[\s\S]*Accessibility/);
    expect(statusHints(status({ platform: "linux", sessionType: "wayland" })).join(" ")).toMatch(/Wayland/);
    expect(statusHints(status({ platform: "linux", sessionType: "x11", driver: { name: "xdotool", ready: false } })).join(" ")).toMatch(/xdotool/);
    expect(statusHints(status({ platform: "linux", sessionType: "x11", hints: ["same", "same"], driver: { name: "x", ready: true } }))).toEqual(["same"]);
  });
});

describe("UAC settings helpers", () => {
  const cfg = (patch: Partial<typeof DEFAULT_COMPUTER_USE> = {}) => ({ ...DEFAULT_COMPUTER_USE, ...patch });
  it("the selector is usable only while elevated on Windows (or to turn it off)", () => {
    expect(uacSelectable(status({ elevated: true }), "off")).toBe(true);
    expect(uacSelectable(status({ elevated: false }), "off")).toBe(false);
    expect(uacSelectable(status({ platform: "darwin", elevated: true }), "off")).toBe(false);
    expect(uacSelectable(status({ elevated: false }), "allow")).toBe(true); // always selectable to turn it off
  });
  it("turning on or moving to Allow needs the confirmation dialog; off never does", () => {
    expect(uacNeedsConfirm(cfg({ uacPrompts: "off", uacAcknowledged: false }), "ask")).toBe(true);
    expect(uacNeedsConfirm(cfg({ uacPrompts: "ask", uacAcknowledged: true }), "allow")).toBe(true);
    expect(uacNeedsConfirm(cfg({ uacPrompts: "ask", uacAcknowledged: true }), "off")).toBe(false);
  });
  it("uacManaged flags the provisioned unattended fleet state (read-only, no dialog)", () => {
    expect(uacManaged(cfg({ uacUnattended: true }))).toBe(true);
    expect(uacManaged(cfg({ uacUnattended: false }))).toBe(false);
  });
});

describe("misc helpers", () => {
  it("accepts only inline image data URLs as previews", () => {
    expect(safePreview("data:image/jpeg;base64,AAAA")).toBeDefined();
    expect(safePreview("https://example.com/x.png")).toBeUndefined();
    expect(safePreview("data:image/svg+xml;base64,AAAA")).toBeUndefined();
    expect(safePreview(42)).toBeUndefined();
  });
  it("filters malformed audit entries and caps the list", () => {
    const good = { at: 1, action: "left_click", summary: "x", result: "ok", durationMs: 1 };
    expect(boundAudit([good, null, { at: "no" }, "x"])).toEqual([good]);
    expect(boundAudit("nope")).toEqual([]);
    expect(boundAudit(Array.from({ length: COMPUTER_LIMITS.auditEntries + 20 }, () => good))).toHaveLength(COMPUTER_LIMITS.auditEntries);
  });
  it("formats recent entries as a time and old ones with a date", () => {
    const now = Date.now();
    expect(formatAuditTime(now - 1000, now)).not.toMatch(/[A-Za-z]{3}\s\d/);
    expect(formatAuditTime(now - 3 * 24 * 3600_000, now).length).toBeGreaterThan(formatAuditTime(now - 1000, now).length);
    expect(formatAuditTime(Number.NaN)).toBe("");
  });
});

describe("permission and Full access helpers", () => {
  it("groups the permission specs by section and sub-heading", () => {
    const actions = permissionGroups("actions");
    expect(actions.map((item) => item.group)).toEqual(["Mouse", "Keyboard", "Utility"]);
    expect(permissionGroups("clipboard")[0].specs.map((spec) => spec.id)).toEqual(["read_clipboard", "write_clipboard"]);
    expect(permissionGroups("limits")).toEqual([]);
    const total = ["actions", "apps", "clipboard", "capture"].flatMap((id) => permissionGroups(id as any)).reduce((sum, item) => sum + item.specs.length, 0);
    expect(total).toBe(24);
  });

  it("counts permissions", () => {
    expect(permissionCounts(DEFAULT_COMPUTER_USE.permissions)).toEqual({ allow: 20, ask: 0, deny: 4 });
    expect(permissionCounts({ ...DEFAULT_COMPUTER_USE.permissions, type: "ask" }).ask).toBe(1);
  });

  it("needs the dialog until acknowledged, or always with re-confirmation", () => {
    expect(needsFullAccessConfirm(DEFAULT_COMPUTER_USE)).toBe(true);
    expect(needsFullAccessConfirm({ ...DEFAULT_COMPUTER_USE, fullAccessAcknowledged: true })).toBe(false);
    expect(needsFullAccessConfirm({ ...DEFAULT_COMPUTER_USE, fullAccessAcknowledged: true, reconfirmFullAccess: true })).toBe(true);
  });

  it("writes mode changes", () => {
    expect(modeChange(DEFAULT_COMPUTER_USE, "full")).toEqual({ approval: "full", fullAccessAcknowledged: true });
    expect(modeChange(DEFAULT_COMPUTER_USE, "auto")).toEqual({ approval: "auto" });
    expect(modeChange({ ...DEFAULT_COMPUTER_USE, reconfirmFullAccess: true }, "auto")).toEqual({ approval: "auto", fullAccessAcknowledged: false });
  });

  it("detects Full access the way the resolver does", () => {
    expect(fullAccessActive({ approval: "full", fullAccessAcknowledged: true })).toBe(true);
    expect(fullAccessActive({ approval: "full", fullAccessAcknowledged: false })).toBe(false);
    expect(fullAccessActive({ approval: "auto", fullAccessAcknowledged: true })).toBe(false);
  });

  it("resets policies but keeps the switch, display and folder, without sharing arrays", () => {
    const reset = resetPolicies({ ...DEFAULT_COMPUTER_USE, enabled: true, display: "2", screenshotFolder: "C:\S", allowedApps: ["x"], approval: "full", fullAccessAcknowledged: true });
    expect(reset).toEqual({ ...DEFAULT_COMPUTER_USE, enabled: true, display: "2", screenshotFolder: "C:\S" });
    expect(reset.permissions).not.toBe(DEFAULT_COMPUTER_USE.permissions);
    expect(reset.blockedApps).not.toBe(DEFAULT_COMPUTER_USE.blockedApps);
  });

  it("clamps the new numeric keys and merges partial permissions", () => {
    expect(clampNumeric("maxTypeChars", "999999", 10)).toBe(4000);
    expect(clampNumeric("inactivityTimeoutSec", "1", 20)).toBe(5);
    expect(resolvedConfig({ permissions: { type: "deny" } as any }).permissions).toEqual({ ...DEFAULT_COMPUTER_USE.permissions, type: "deny" });
  });
});
