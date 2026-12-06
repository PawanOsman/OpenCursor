/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import {
  COMPUTER_APPROVAL_MODES, COMPUTER_FIXED_POLICIES, COMPUTER_LIST_SPECS, COMPUTER_NUMBER_SPECS, COMPUTER_PERMISSION_SPECS, COMPUTER_SECTIONS,
  COMPUTER_TOGGLE_SPECS, FULL_ACCESS_BYPASSES, FULL_ACCESS_KEEPS, FULL_ACCESS_WARNING,
} from "./catalog";
import { normalizeComputerUse, normalizePermissions } from "./settings";
import { COMPUTER_ACTIONS, DEFAULT_COMPUTER_USE } from "./types";

describe("catalog", () => {
  it("has exactly one permission entry per tool action, with the defaults of DEFAULT_COMPUTER_USE", () => {
    expect(COMPUTER_PERMISSION_SPECS.map(spec => spec.id).sort()).toEqual([...COMPUTER_ACTIONS].sort());
    for (const spec of COMPUTER_PERMISSION_SPECS) {
      expect(spec.default, spec.id).toBe(DEFAULT_COMPUTER_USE.permissions[spec.id]);
      expect(spec.label && spec.description && spec.group, spec.id).toBeTruthy();
    }
  });
  it("only references declared sections, and every section has an entry", () => {
    const sections = new Set(COMPUTER_SECTIONS.map(section => section.id));
    const used = new Set<string>([
      ...COMPUTER_PERMISSION_SPECS.map(spec => spec.section), ...COMPUTER_TOGGLE_SPECS.map(spec => spec.section),
      ...COMPUTER_NUMBER_SPECS.map(spec => spec.section), ...COMPUTER_LIST_SPECS.map(spec => spec.section),
    ]);
    for (const id of used) expect(sections.has(id as never), id).toBe(true);
    for (const id of sections) expect(used.has(id), id).toBe(true);
  });
  it("toggles and numbers point at real keys, defaults and ranges", () => {
    const keys = new Set<string>();
    for (const spec of COMPUTER_TOGGLE_SPECS) {
      expect(typeof DEFAULT_COMPUTER_USE[spec.key], spec.key).toBe("boolean");
      expect(spec.default, spec.key).toBe(DEFAULT_COMPUTER_USE[spec.key]);
      expect(keys.has(spec.key), `duplicate ${spec.key}`).toBe(false);
      keys.add(spec.key);
    }
    for (const spec of COMPUTER_NUMBER_SPECS) {
      expect(spec.default, spec.key).toBe(DEFAULT_COMPUTER_USE[spec.key]);
      expect(spec.default, spec.key).toBeGreaterThanOrEqual(spec.min);
      expect(spec.default, spec.key).toBeLessThanOrEqual(spec.max);
      // the normaliser clamps exactly to the advertised range
      const low = normalizeComputerUse({ [spec.key]: spec.min - 1e6 })[spec.key];
      const high = normalizeComputerUse({ [spec.key]: spec.max + 1e6 })[spec.key];
      expect([spec.key, low]).toEqual([spec.key, spec.min]);
      expect([spec.key, high]).toEqual([spec.key, spec.max]);
    }
    for (const spec of COMPUTER_LIST_SPECS) expect(spec.default, spec.key).toEqual(DEFAULT_COMPUTER_USE[spec.key]);
  });
  it("offers all four approval modes with Full access last and flagged dangerous", () => {
    expect(COMPUTER_APPROVAL_MODES.map(mode => mode.id)).toEqual(["ask", "new-apps", "auto", "full"]);
    expect(COMPUTER_APPROVAL_MODES[3]).toMatchObject({ label: "Full access (bypass all restrictions)", danger: true });
  });
  it("states plainly what Full access bypasses and keeps", () => {
    expect(FULL_ACCESS_BYPASSES.length).toBeGreaterThan(4);
    expect(FULL_ACCESS_KEEPS.join(" ")).toMatch(/emergency stop/i);
    expect(FULL_ACCESS_KEEPS.join(" ")).toMatch(/audit log/i);
    expect(FULL_ACCESS_WARNING).toMatch(/no approval prompts/);
    expect(COMPUTER_FIXED_POLICIES.filter(policy => !policy.bypassedByFull).map(policy => policy.id)).toEqual(expect.arrayContaining(["master", "container", "emergency-stop"]));
  });
});

describe("settings migration", () => {
  it("keeps today's behaviour for settings stored before permissions existed", () => {
    const legacy = { enabled: true, approval: "auto", allowedApps: ["notepad"], clipboardAccess: false, allowLaunch: false };
    const n = normalizeComputerUse(legacy);
    expect(n.permissions).toEqual(DEFAULT_COMPUTER_USE.permissions);
    expect(n.allowedApps).toEqual(["notepad"]);
    expect(n.blockPasswordFields && n.blockLaunchers && n.blockWinKeys && n.blockDangerousChords && n.requireKnownWindow && n.closeNeedsAllowlist && n.maskProtectedApps && n.auditLog).toBe(true);
    expect(n.fullAccessAcknowledged).toBe(false);
    expect(n.maxTypeChars).toBe(4000);
    expect(n.inactivityTimeoutSec).toBe(20);
  });
  it("turns the old clipboard and launch switches into permissions", () => {
    const n = normalizeComputerUse({ clipboardAccess: true, allowLaunch: true });
    expect(n.permissions).toMatchObject({ read_clipboard: "allow", write_clipboard: "allow", focus_window: "allow", open_application: "allow", left_click: "allow" });
    expect(n.clipboardAccess).toBe(true);
    expect(n.allowLaunch).toBe(true);
  });
  it("a stored permission wins over the old switch, and the derived flags follow the permissions", () => {
    const n = normalizeComputerUse({ clipboardAccess: true, permissions: { read_clipboard: "deny", write_clipboard: "deny" } });
    expect(n.permissions.read_clipboard).toBe("deny");
    expect(n.clipboardAccess).toBe(false);
    const ask = normalizeComputerUse({ permissions: { open_application: "ask" } });
    expect(ask.allowLaunch).toBe(true);
  });
  it("repairs invalid permission values and ignores unknown actions", () => {
    const n = normalizeComputerUse({ permissions: { type: "maybe", key: 5, left_click: "deny", teleport: "allow", scroll: null } });
    expect(n.permissions.type).toBe("allow");
    expect(n.permissions.key).toBe("allow");
    expect(n.permissions.left_click).toBe("deny");
    expect(n.permissions.scroll).toBe("allow");
    expect(n.permissions).not.toHaveProperty("teleport");
    expect(Object.keys(n.permissions).sort()).toEqual([...COMPUTER_ACTIONS].sort());
    expect(Object.keys(normalizePermissions("junk")).length).toBe(COMPUTER_ACTIONS.length);
  });
  it("coerces non-boolean policy values to the defaults", () => {
    const n = normalizeComputerUse({ blockPasswordFields: "no", blockWinKeys: 0, auditLog: null, reconfirmFullAccess: "yes" });
    expect(n.blockPasswordFields).toBe(true);
    expect(n.blockWinKeys).toBe(true);
    expect(n.auditLog).toBe(true);
    expect(n.reconfirmFullAccess).toBe(false);
  });
  it("is idempotent", () => {
    const once = normalizeComputerUse({ enabled: true, approval: "full", fullAccessAcknowledged: true, permissions: { type: "ask" }, maxTypeChars: 123 });
    expect(normalizeComputerUse(once)).toEqual(once);
  });
  it("does not share the default permission map", () => {
    const a = normalizeComputerUse(undefined);
    a.permissions.type = "deny";
    expect(normalizeComputerUse(undefined).permissions.type).toBe("allow");
    expect(DEFAULT_COMPUTER_USE.permissions.type).toBe("allow");
  });
});

describe("Full access confirmation in the stored settings", () => {
  it("is refused (falls back to ask) until the warning was confirmed", () => {
    expect(normalizeComputerUse({ approval: "full" })).toMatchObject({ approval: "ask", fullAccessAcknowledged: false });
    expect(normalizeComputerUse({ approval: "full", fullAccessAcknowledged: false })).toMatchObject({ approval: "ask" });
  });
  it("is kept once the dialog wrote both keys", () => {
    expect(normalizeComputerUse({ approval: "full", fullAccessAcknowledged: true })).toMatchObject({ approval: "full", fullAccessAcknowledged: true });
  });
  it("leaving Full access keeps the confirmation, unless re-confirmation is on", () => {
    expect(normalizeComputerUse({ approval: "auto", fullAccessAcknowledged: true })).toMatchObject({ approval: "auto", fullAccessAcknowledged: true });
    expect(normalizeComputerUse({ approval: "auto", fullAccessAcknowledged: true, reconfirmFullAccess: true })).toMatchObject({ fullAccessAcknowledged: false });
    expect(normalizeComputerUse({ approval: "full", fullAccessAcknowledged: true, reconfirmFullAccess: true })).toMatchObject({ approval: "full", fullAccessAcknowledged: true });
  });
  it("unknown modes fall back to ask", () => {
    expect(normalizeComputerUse({ approval: "root" }).approval).toBe("ask");
  });
});
