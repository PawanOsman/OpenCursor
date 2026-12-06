/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it } from "vitest";
import { normalizeAppList, normalizeComputerUse, normalizeShortcut, setUacProvisioned } from "./settings";
import { COMPUTER_LIMITS, DEFAULT_BLOCKED_APPS, DEFAULT_COMPUTER_USE } from "./types";

describe("normalizeComputerUse", () => {
  it("returns the safe defaults for anything that is not an object", () => {
    for (const raw of [undefined, null, 5, "x", [], true]) expect(normalizeComputerUse(raw)).toEqual(DEFAULT_COMPUTER_USE);
    expect(DEFAULT_COMPUTER_USE.enabled).toBe(false);
    expect(DEFAULT_COMPUTER_USE.approval).toBe("ask");
    expect(DEFAULT_COMPUTER_USE.clipboardAccess).toBe(false);
    expect(DEFAULT_COMPUTER_USE.allowLaunch).toBe(false);
    expect(DEFAULT_COMPUTER_USE.saveScreenshots).toBe(false);
  });
  it("does not share the default arrays", () => {
    const a = normalizeComputerUse(undefined);
    a.blockedApps.push("x");
    expect(normalizeComputerUse(undefined).blockedApps).toEqual([...DEFAULT_BLOCKED_APPS]);
  });
  it("clamps numbers to the limits and rounds them", () => {
    const n = normalizeComputerUse({ maxEdge: 99999, quality: 1, stepDelayMs: -5, maxActionsPerRun: 0.4, maxActionsPerMinute: 1e9 });
    expect(n.maxEdge).toBe(COMPUTER_LIMITS.maxEdge[1]);
    expect(n.quality).toBe(COMPUTER_LIMITS.quality[0]);
    expect(n.stepDelayMs).toBe(0);
    expect(n.maxActionsPerRun).toBe(COMPUTER_LIMITS.maxActionsPerRun[0]);
    expect(n.maxActionsPerMinute).toBe(COMPUTER_LIMITS.maxActionsPerMinute[1]);
    expect(normalizeComputerUse({ quality: 80.6 }).quality).toBe(81);
    expect(normalizeComputerUse({ maxEdge: "big" }).maxEdge).toBe(DEFAULT_COMPUTER_USE.maxEdge);
    expect(normalizeComputerUse({ maxEdge: NaN }).maxEdge).toBe(DEFAULT_COMPUTER_USE.maxEdge);
    expect(normalizeComputerUse({ maxEdge: Infinity }).maxEdge).toBe(DEFAULT_COMPUTER_USE.maxEdge);
  });
  it("only accepts known approval modes and real booleans", () => {
    expect(normalizeComputerUse({ approval: "auto" }).approval).toBe("auto");
    expect(normalizeComputerUse({ approval: "new-apps" }).approval).toBe("new-apps");
    expect(normalizeComputerUse({ approval: "yolo" }).approval).toBe("ask");
    expect(normalizeComputerUse({ enabled: "true" }).enabled).toBe(false);
    expect(normalizeComputerUse({ enabled: true }).enabled).toBe(true);
    expect(normalizeComputerUse({ allowTerminals: 1 }).allowTerminals).toBe(false);
  });
  it("forces saveScreenshots off without a folder", () => {
    expect(normalizeComputerUse({ saveScreenshots: true }).saveScreenshots).toBe(false);
    expect(normalizeComputerUse({ saveScreenshots: true, screenshotFolder: "  " }).saveScreenshots).toBe(false);
    const ok = normalizeComputerUse({ saveScreenshots: true, screenshotFolder: " C:/shots " });
    expect(ok.saveScreenshots).toBe(true);
    expect(ok.screenshotFolder).toBe("C:/shots");
    expect(normalizeComputerUse({ screenshotFolder: "a\0b" }).screenshotFolder).toBe("");
    // a relative folder would resolve against the app's working directory: not accepted
    expect(normalizeComputerUse({ saveScreenshots: true, screenshotFolder: "shots" })).toMatchObject({ screenshotFolder: "", saveScreenshots: false });
    expect(normalizeComputerUse({ screenshotFolder: "..\\..\\x" }).screenshotFolder).toBe("");
    expect(normalizeComputerUse({ screenshotFolder: "\\\\server\\share\\shots" }).screenshotFolder).toBe("\\\\server\\share\\shots");
    expect(normalizeComputerUse({ screenshotFolder: "C:/" + "x".repeat(5000) }).screenshotFolder).toHaveLength(COMPUTER_LIMITS.folderChars);
  });
  it("validates the display id", () => {
    expect(normalizeComputerUse({ display: "2528732444" }).display).toBe("2528732444");
    expect(normalizeComputerUse({ display: "a b" }).display).toBe("");
    expect(normalizeComputerUse({ display: 3 }).display).toBe("");
  });
  it("keeps an empty blocked list the user chose but restores defaults for a missing one", () => {
    expect(normalizeComputerUse({ blockedApps: [] }).blockedApps).toEqual([]);
    expect(normalizeComputerUse({}).blockedApps).toEqual([...DEFAULT_BLOCKED_APPS]);
    expect(normalizeComputerUse({ blockedApps: "x" }).blockedApps).toEqual([...DEFAULT_BLOCKED_APPS]);
  });
  it("is idempotent", () => {
    const once = normalizeComputerUse({ enabled: true, maxEdge: 3000, emergencyShortcut: "nope", allowedApps: [" a ", "A"] });
    expect(normalizeComputerUse(once)).toEqual(once);
  });
});

describe("normalizeAppList", () => {
  it("trims, de-duplicates case-insensitively, drops junk and bounds the list", () => {
    expect(normalizeAppList([" Notepad ", "notepad", "", 5, null, "calc\0", "title:*x*"])).toEqual(["Notepad", "title:*x*"]);
    expect(normalizeAppList("x", ["d"])).toEqual(["d"]);
    expect(normalizeAppList(Array.from({ length: 500 }, (_, i) => `app${i}`))).toHaveLength(COMPUTER_LIMITS.listEntries);
    expect(normalizeAppList(["x".repeat(1000)])[0]).toHaveLength(COMPUTER_LIMITS.listEntryChars);
  });
});

describe("normalizeShortcut", () => {
  it("accepts modifier chords and rejects OS-owned or malformed ones", () => {
    expect(normalizeShortcut("Ctrl+Alt+Shift+Backspace")).toBe("Ctrl+Alt+Shift+Backspace");
    expect(normalizeShortcut("CommandOrControl+Shift+F9")).toBe("CommandOrControl+Shift+F9");
    for (const bad of ["Ctrl+Alt+Delete", "Ctrl+Shift+Esc", "Alt+F4", "alt+tab", "A", "Ctrl", "Ctrl+Shift", "Ctrl+Alt+F25", "Foo+A", "", 4, undefined, "Ctrl+Alt+Shift+Meta+A+B"]) {
      expect(normalizeShortcut(bad), String(bad)).toBe(DEFAULT_COMPUTER_USE.emergencyShortcut);
    }
    expect(normalizeShortcut("Ctrl+Alt+Q", "Ctrl+Alt+F9")).toBe("Ctrl+Alt+Q");
    expect(normalizeShortcut("nope", "Ctrl+Alt+F9")).toBe("Ctrl+Alt+F9");
  });
  it("canonicalises the casing to Electron accelerator names", () => {
    expect(normalizeShortcut("ctrl+alt+shift+f12")).toBe("Ctrl+Alt+Shift+F12");
    expect(normalizeShortcut("control+option+q")).toBe("Ctrl+Alt+Q");
    expect(normalizeShortcut("ctrl+shift+esc2")).toBe(DEFAULT_COMPUTER_USE.emergencyShortcut);
    expect(normalizeShortcut("CTRL+ALT+BACKSPACE")).toBe("Ctrl+Alt+Backspace");
  });
  it("refuses everyday chords: a global shortcut needs two modifiers or a function key", () => {
    for (const bad of ["Shift+A", "Ctrl+C", "Ctrl+V", "Alt+Q", "Ctrl+Z"]) expect(normalizeShortcut(bad), bad).toBe(DEFAULT_COMPUTER_USE.emergencyShortcut);
    expect(normalizeShortcut("Ctrl+F9")).toBe("Ctrl+F9");
    expect(normalizeShortcut("Ctrl+Shift+Q")).toBe("Ctrl+Shift+Q");
  });
  it("normalises the stored shortcut through normalizeComputerUse", () => {
    expect(normalizeComputerUse({ emergencyShortcut: "ctrl+alt+shift+f12" }).emergencyShortcut).toBe("Ctrl+Alt+Shift+F12");
  });
});

describe("UAC prompt handling (SPEC8b)", () => {
  afterEach(() => setUacProvisioned(false));
  it("keeps uacPrompts off unless acknowledged, and drops the flag when off", () => {
    expect(normalizeComputerUse({ uacPrompts: "allow" }).uacPrompts).toBe("off");
    const on = normalizeComputerUse({ uacPrompts: "ask", uacAcknowledged: true });
    expect(on.uacPrompts).toBe("ask");
    expect(on.uacAcknowledged).toBe(true);
    const off = normalizeComputerUse({ uacPrompts: "off", uacAcknowledged: true });
    expect(off.uacPrompts).toBe("off");
    expect(off.uacAcknowledged).toBe(false);
  });
  it("an unknown mode falls back to off", () => {
    expect(normalizeComputerUse({ uacPrompts: "bogus", uacAcknowledged: true }).uacPrompts).toBe("off");
  });
  it("operator provisioning (setUacProvisioned) satisfies the acknowledgement so a fleet machine is plug-and-play", () => {
    setUacProvisioned(true);
    const fleet = normalizeComputerUse({ uacPrompts: "allow", uacUnattended: true });
    expect(fleet.uacPrompts).toBe("allow");
    expect(fleet.uacAcknowledged).toBe(true);
    expect(fleet.uacUnattended).toBe(true);
    // the stored flag is irrelevant: provisioning alone decides
    expect(normalizeComputerUse({ uacPrompts: "allow" }).uacUnattended).toBe(true);
  });
  it("a stored uacUnattended is ignored without provisioning", () => {
    const stored = normalizeComputerUse({ uacPrompts: "allow", uacUnattended: true });
    expect(stored.uacUnattended).toBe(false);
    expect(stored.uacPrompts).toBe("off");
    expect(stored.uacAcknowledged).toBe(false);
  });
  it("unattended only sticks together with allow", () => {
    setUacProvisioned(true);
    expect(normalizeComputerUse({ uacPrompts: "ask", uacUnattended: true }).uacUnattended).toBe(false);
    expect(normalizeComputerUse({ uacPrompts: "allow", uacUnattended: true }).uacUnattended).toBe(true);
    // provisioning also satisfies the acknowledgement for "ask", but unattended itself is only meaningful with "allow"
    expect(normalizeComputerUse({ uacPrompts: "ask", uacUnattended: true }).uacPrompts).toBe("ask");
  });
  it("setUacProvisioned accepts only the boolean true", () => {
    setUacProvisioned("yes" as never);
    expect(normalizeComputerUse({ uacPrompts: "allow" }).uacUnattended).toBe(false);
    setUacProvisioned(true);
    expect(normalizeComputerUse({ uacPrompts: "allow" }).uacUnattended).toBe(true);
    setUacProvisioned(false);
    expect(normalizeComputerUse({ uacPrompts: "allow" }).uacUnattended).toBe(false);
  });
  it("interactive allow without acknowledgement or provisioning is still forced off, and unattended defaults false", () => {
    expect(normalizeComputerUse({ uacPrompts: "allow" }).uacPrompts).toBe("off");
    expect(normalizeComputerUse({}).uacUnattended).toBe(false);
  });
});
