/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { applyComputerCustom, COMPUTER_CUSTOM_KEYS, customFromGlobal, normalizeComputerCustom, sameComputerCustom } from "./custom";
import { effectiveComputerUse } from "./session";
import { COMPUTER_ACTIONS, DEFAULT_COMPUTER_USE, type ComputerUseConfig } from "./types";

const global = (patch: Partial<ComputerUseConfig> = {}): ComputerUseConfig => ({ ...DEFAULT_COMPUTER_USE, enabled: true, ...patch });

describe("Custom computer rules", () => {
  it("customFromGlobal is a complete copy covering every one of the 24 actions", () => {
    const rules = customFromGlobal(global({ allowedApps: ["a"] }));
    expect(Object.keys(rules.permissions).sort()).toEqual([...COMPUTER_ACTIONS].sort());
    expect(COMPUTER_ACTIONS).toHaveLength(24);
    expect(rules.allowedApps).toEqual(["a"]);
    rules.allowedApps.push("b");
    expect(DEFAULT_COMPUTER_USE.allowedApps).toEqual([]);
  });
  it("Full access in the global config reads as ask", () => {
    expect(customFromGlobal(global({ approval: "full", fullAccessAcknowledged: true })).approval).toBe("ask");
  });
  it("normalizes: clamps numbers, drops bad lists and permissions, never accepts full", () => {
    const rules = normalizeComputerCustom({ approval: "full", permissions: { key: "deny", type: "wat" }, maxTypeChars: -5, quality: 1000, allowedApps: ["x", "X", " y "], blockedApps: "no", allowSelf: "yes" });
    expect(rules.approval).toBe("ask");
    expect(rules.permissions.key).toBe("deny");
    expect(rules.permissions.type).toBe("allow");
    expect(rules.maxTypeChars).toBe(1);
    expect(rules.quality).toBe(95);
    expect(rules.allowedApps).toEqual(["x", "y"]);
    expect(rules.blockedApps).toEqual(DEFAULT_COMPUTER_USE.blockedApps);
    expect(rules.allowSelf).toBe(false);
  });
  it("host-global settings are not part of the rules", () => {
    for (const key of ["enabled", "screenshotFolder", "saveScreenshots", "auditLog", "showIndicator", "emergencyShortcut", "reconfirmFullAccess", "inactivityTimeoutSec", "logTypedText"] as const) expect(COMPUTER_CUSTOM_KEYS.has(key)).toBe(false);
    const g = global({ screenshotFolder: "C:/shots", emergencyShortcut: "Ctrl+Alt+F9", auditLog: false });
    const merged = applyComputerCustom(g, { ...customFromGlobal(g), maxActionsPerRun: 3 });
    expect(merged).toMatchObject({ screenshotFolder: "C:/shots", emergencyShortcut: "Ctrl+Alt+F9", auditLog: false, maxActionsPerRun: 3 });
  });
  it("effectiveComputerUse lays the session rules over the global config; the master switch stays a hard gate", () => {
    const custom = { ...customFromGlobal(global()), approval: "auto" as const, allowedApps: ["calc"] };
    custom.permissions = { ...custom.permissions, left_click: "deny", read_clipboard: "allow" };
    const eff = effectiveComputerUse(global({ approval: "ask" }), { enabled: true, approval: "custom", custom });
    expect(eff).toMatchObject({ enabled: true, approval: "auto", allowedApps: ["calc"], fullAccessAcknowledged: false, clipboardAccess: true });
    expect(eff.permissions.left_click).toBe("deny");
    expect(effectiveComputerUse(global({ enabled: false }), { enabled: true, approval: "custom", custom }).enabled).toBe(false);
    expect(effectiveComputerUse(global(), { enabled: false, approval: "custom", custom }).enabled).toBe(false);
  });
  it("custom without saved rules follows a copy of the global config and ignores global Full access", () => {
    const eff = effectiveComputerUse(global({ approval: "full", fullAccessAcknowledged: true, allowedApps: ["g"] }), { enabled: true, approval: "custom" });
    expect(eff).toMatchObject({ approval: "ask", fullAccessAcknowledged: false, allowedApps: ["g"] });
  });
  it("compares rule sets by value", () => {
    const a = customFromGlobal(global());
    expect(sameComputerCustom(a, structuredClone(a))).toBe(true);
    expect(sameComputerCustom(a, { ...a, maxActionsPerRun: 5 })).toBe(false);
  });
});
