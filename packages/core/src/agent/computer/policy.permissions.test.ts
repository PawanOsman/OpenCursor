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
  chordPolicy, decideComputerAction, effectiveLimits, isFullAccess, permissionDeniedReason, permissionFor, protectedApps,
  type ComputerPolicyInput,
} from "./policy";
import { COMPUTER_ACTIONS, COMPUTER_LIMITS, DEFAULT_BLOCKED_APPS, DEFAULT_COMPUTER_USE, type ComputerAction, type ComputerPermission, type ComputerTarget, type ComputerUseConfig } from "./types";

const allow = Object.fromEntries(COMPUTER_ACTIONS.map(action => [action, "allow"])) as Record<ComputerAction, ComputerPermission>;
const settings = (patch: Partial<ComputerUseConfig> = {}): ComputerUseConfig =>
  ({ ...DEFAULT_COMPUTER_USE, enabled: true, approval: "auto", blockedApps: [...DEFAULT_BLOCKED_APPS], permissions: { ...allow }, ...patch });
const withPerm = (action: ComputerAction, value: ComputerPermission, patch: Partial<ComputerUseConfig> = {}) => settings({ permissions: { ...allow, [action]: value }, ...patch });
const target = (app: string, title = "", extra: Partial<ComputerTarget> = {}): ComputerTarget => ({ app, title, pid: 1, ...extra });
const notepad = target("notepad.exe", "Untitled - Notepad");
const full = { approval: "full", fullAccessAcknowledged: true } as const;

function decide(s: ComputerUseConfig, action: ComputerAction, extra: Partial<ComputerPolicyInput> = {}) {
  const input: ComputerPolicyInput = {
    settings: s, action, targets: [notepad], hostAvailable: true, hostElevated: false,
    state: { sessionConsent: true, consentedApps: new Set() }, ...extra,
  };
  return decideComputerAction(input);
}

describe("per-action permissions (one block per action)", () => {
  // uac_respond has its own resolver branch and tests (uac.test.ts).
  for (const action of COMPUTER_ACTIONS.filter(a => a !== "uac_respond")) {
    describe(action, () => {
      it("deny refuses it with the permission rule", () => {
        expect(decide(withPerm(action, "deny"), action)).toMatchObject({ kind: "deny", rule: "permission", reason: permissionDeniedReason(action) });
      });
      it("allow lets it run", () => {
        expect(decide(withPerm(action, "allow"), action).kind).toBe("allow");
      });
      it("ask raises a one-call action card, and the granted call runs", () => {
        expect(decide(withPerm(action, "ask"), action)).toMatchObject({ kind: "consent", request: { kind: "action" } });
        expect(decide(withPerm(action, "ask"), action, { askGranted: true }).kind).toBe("allow");
      });
      it("Full access allows it whatever the permission says", () => {
        expect(decide(withPerm(action, "deny", full), action)).toEqual({ kind: "allow", approval: "full" });
      });
    });
  }
  it("a deny on one action leaves the others alone", () => {
    const s = withPerm("type", "deny");
    expect(decide(s, "type").kind).toBe("deny");
    expect(decide(s, "key").kind).toBe("allow");
    expect(decide(s, "left_click").kind).toBe("allow");
  });
});

describe("resolver order: deny wins, then Full access, then asks", () => {
  it("a denied permission beats an allow-listed app", () => {
    expect(decide(withPerm("left_click", "deny", { allowedApps: ["notepad"] }), "left_click")).toMatchObject({ kind: "deny", rule: "permission" });
  });
  it("a denied app beats an allow permission and the allowed list", () => {
    expect(decide(settings({ allowedApps: ["notepad"], deniedApps: ["notepad"] }), "left_click")).toMatchObject({ kind: "deny", rule: "denied" });
  });
  it("a refusal beats a pending ask (nothing is asked about an action that is refused anyway)", () => {
    expect(decide(withPerm("type", "ask", { deniedApps: ["notepad"] }), "type")).toMatchObject({ kind: "deny", rule: "denied" });
  });
  it("asks come after the chat consent: session, then app, then action", () => {
    const s = withPerm("left_click", "ask", { approval: "new-apps" });
    const fresh = { sessionConsent: false, consentedApps: new Set<string>() };
    expect(decide(s, "left_click", { state: fresh })).toMatchObject({ kind: "consent", request: { kind: "session" } });
    expect(decide(s, "left_click", { state: { ...fresh, sessionConsent: true } })).toMatchObject({ kind: "consent", request: { kind: "app" } });
    expect(decide(s, "left_click", { state: { sessionConsent: true, consentedApps: new Set(["notepad"]) } })).toMatchObject({ kind: "consent", request: { kind: "action" } });
  });
  it("mode ask does not double-prompt input actions (the loop's chat card covers them) but still asks about observe actions", () => {
    expect(decide(withPerm("left_click", "ask", { approval: "ask" }), "left_click").kind).toBe("allow");
    expect(decide(withPerm("screenshot", "ask", { approval: "ask" }), "screenshot", { targets: [] })).toMatchObject({ kind: "consent", request: { kind: "action" } });
  });
  it("the action card names the target app when known", () => {
    expect(decide(withPerm("left_click", "ask"), "left_click")).toMatchObject({ kind: "consent", request: { kind: "action", app: "notepad.exe", title: "Untitled - Notepad" } });
  });
  it("host unavailable is refused even under Full access, but being elevated is not (SPEC8b §4)", () => {
    expect(decide(settings(full), "screenshot", { hostAvailable: false })).toMatchObject({ kind: "deny", rule: "unavailable" });
    expect(decide(settings(full), "screenshot", { hostElevated: true }).kind).toBe("allow");
  });
});

describe("Full access bypasses every restriction", () => {
  const f = settings(full);
  it("is active only after the warning was confirmed", () => {
    expect(isFullAccess(f)).toBe(true);
    expect(isFullAccess(settings({ approval: "full", fullAccessAcknowledged: false }))).toBe(false);
    expect(isFullAccess(settings({ approval: "auto", fullAccessAcknowledged: true }))).toBe(false);
    expect(decide(settings({ approval: "full", fullAccessAcknowledged: false }), "left_click", { targets: [target("1password.exe")] })).toMatchObject({ kind: "deny", rule: "blocked" });
  });
  it("ignores protected, denied and terminal apps, OpenCursor itself, launchers, passwords and unknown windows", () => {
    const loaded = settings({ ...full, deniedApps: ["notepad"], allowedApps: ["calc"] });
    for (const t of [target("1password.exe"), target("notepad.exe"), target("windowsterminal.exe"), target("searchhost.exe"), target("opencursor.exe", "", { isSelf: true }), target("x.exe", "", { elevated: true })]) {
      expect(decide(loaded, "left_click", { targets: [t] })).toEqual({ kind: "allow", approval: "full" });
    }
    expect(decide(loaded, "type", { targets: [target("app.exe", "", { passwordField: true })] }).kind).toBe("allow");
    expect(decide(loaded, "key", { targets: [] }).kind).toBe("allow");
    expect(decide(loaded, "key", { targets: [undefined] }).kind).toBe("allow");
    expect(decide(loaded, "key", { closesWindow: true, targets: [notepad] }).kind).toBe("allow");
  });
  it("never prompts, even in a chat without screen consent", () => {
    expect(decide(f, "left_click", { state: { sessionConsent: false, consentedApps: new Set() } })).toEqual({ kind: "allow", approval: "full" });
  });
  it("lifts masking, caps and chord guards", () => {
    const s = settings({ ...full, maxTypeChars: 10, maxScrollTicks: 2, maxWaitSeconds: 2, maxHoldSeconds: 1, maxClipboardChars: 100, deniedApps: ["x"] });
    expect(protectedApps(s)).toEqual([]);
    expect(effectiveLimits(s)).toEqual({ typeChars: COMPUTER_LIMITS.typeChars, clipboardChars: COMPUTER_LIMITS.clipboardChars, scrollTicks: 50, waitSeconds: 30, holdSeconds: 10 });
    expect(chordPolicy(s)).toEqual({ allowMeta: true, allowDangerous: true });
    expect(permissionFor(withPerm("type", "deny", full), "type")).toBe("allow");
  });
});

describe("policy toggles", () => {
  it("blockPasswordFields", () => {
    const pw = target("app.exe", "Login", { passwordField: true });
    expect(decide(settings(), "type", { targets: [pw] })).toMatchObject({ rule: "password" });
    expect(decide(settings({ blockPasswordFields: false }), "type", { targets: [pw] }).kind).toBe("allow");
  });
  it("blockLaunchers", () => {
    const launcher = target("searchhost.exe");
    expect(decide(settings(), "key", { targets: [launcher] })).toMatchObject({ rule: "blocked" });
    expect(decide(settings({ blockLaunchers: false }), "key", { targets: [launcher] }).kind).toBe("allow");
  });
  it("requireKnownWindow", () => {
    expect(decide(settings(), "key", { targets: [] })).toMatchObject({ rule: "unknown" });
    expect(decide(settings({ requireKnownWindow: false }), "key", { targets: [] }).kind).toBe("allow");
  });
  it("closeNeedsAllowlist", () => {
    expect(decide(settings(), "key", { closesWindow: true })).toMatchObject({ rule: "close" });
    expect(decide(settings({ closeNeedsAllowlist: false }), "key", { closesWindow: true }).kind).toBe("allow");
  });
  it("allowSelf and allowTerminals", () => {
    const self = target("opencursor.exe", "", { isSelf: true });
    const term = target("cmd.exe");
    expect(decide(settings(), "left_click", { targets: [self] })).toMatchObject({ rule: "self" });
    expect(decide(settings({ allowSelf: true }), "left_click", { targets: [self] }).kind).toBe("allow");
    expect(decide(settings(), "left_click", { targets: [term] })).toMatchObject({ rule: "terminal" });
    expect(decide(settings({ allowTerminals: true }), "left_click", { targets: [term] }).kind).toBe("allow");
  });
  it("maskProtectedApps controls what is masked and hidden", () => {
    expect(protectedApps(settings({ deniedApps: ["secret"] }))).toEqual([...DEFAULT_BLOCKED_APPS, "secret"]);
    expect(protectedApps(settings({ maskProtectedApps: false, deniedApps: ["secret"] }))).toEqual([]);
  });
  it("blockWinKeys and blockDangerousChords drive chordPolicy", () => {
    expect(chordPolicy(settings())).toEqual({ allowMeta: false, allowDangerous: false });
    expect(chordPolicy(settings({ blockWinKeys: false }))).toEqual({ allowMeta: true, allowDangerous: false });
    expect(chordPolicy(settings({ blockDangerousChords: false }))).toEqual({ allowMeta: false, allowDangerous: true });
  });
  it("numeric caps feed effectiveLimits", () => {
    expect(effectiveLimits(settings({ maxTypeChars: 10, maxClipboardChars: 200, maxScrollTicks: 4, maxWaitSeconds: 3, maxHoldSeconds: 2 })))
      .toEqual({ typeChars: 10, clipboardChars: 200, scrollTicks: 4, waitSeconds: 3, holdSeconds: 2 });
  });
});

describe("permissionFor on a settings object that is not normalised", () => {
  it("falls back to the default of the action, not to allow", () => {
    const raw = { ...DEFAULT_COMPUTER_USE, permissions: {} } as unknown as ComputerUseConfig;
    expect(permissionFor(raw, "read_clipboard")).toBe(DEFAULT_COMPUTER_USE.permissions.read_clipboard);
    expect(permissionFor({ ...DEFAULT_COMPUTER_USE, permissions: undefined } as unknown as ComputerUseConfig, "open_application")).toBe(DEFAULT_COMPUTER_USE.permissions.open_application);
  });
});
