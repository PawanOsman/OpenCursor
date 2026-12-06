/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { actionKind, allowedMatch, appKey, decideComputerAction, isObserveAction, isTerminalTarget, isTrustedImagePath, matchApp, matchesAny, trustedImageRoots, type ComputerPolicyInput } from "./policy";
import { DEFAULT_BLOCKED_APPS, DEFAULT_COMPUTER_USE, COMPUTER_ACTIONS, LAUNCHER_APPS, type ComputerAction, type ComputerTarget, type ComputerUseConfig } from "./types";

const allowAll = Object.fromEntries(COMPUTER_ACTIONS.map(action => [action, "allow"])) as ComputerUseConfig["permissions"];
const settings = (patch: Partial<ComputerUseConfig> = {}): ComputerUseConfig => ({ ...DEFAULT_COMPUTER_USE, enabled: true, blockedApps: [...DEFAULT_BLOCKED_APPS], permissions: allowAll, ...patch });
const target = (app: string, title = "", extra: Partial<ComputerTarget> = {}): ComputerTarget => ({ app, title, pid: 1, ...extra });
const notepad = target("notepad.exe", "Untitled - Notepad");

function decide(patch: Partial<ComputerPolicyInput> & { s?: Partial<ComputerUseConfig> } = {}) {
  const { s, ...rest } = patch;
  return decideComputerAction({
    settings: settings(s), action: "left_click", targets: [notepad, notepad], hostAvailable: true, hostElevated: false,
    state: { sessionConsent: true, consentedApps: new Set() }, ...rest,
  });
}

describe("matchApp", () => {
  it("matches process names case-insensitively with an optional .exe", () => {
    expect(matchApp("notepad", notepad)).toBe(true);
    expect(matchApp("Notepad.EXE", notepad)).toBe(true);
    expect(matchApp("notepad.exe", target("NOTEPAD"))).toBe(true);
    expect(matchApp("note", notepad)).toBe(false);
    expect(matchApp("notepad", target("notepad++.exe"))).toBe(false);
  });
  it("supports * wildcards in names", () => {
    expect(matchApp("note*", notepad)).toBe(true);
    expect(matchApp("*pad", notepad)).toBe(true);
    expect(matchApp("*", notepad)).toBe(true);
    expect(matchApp("n*x", notepad)).toBe(false);
  });
  it("globs window titles with the title: prefix", () => {
    const doc = target("winword.exe", "Quarterly Invoice 2026 - Word");
    expect(matchApp("title:*Invoice*", doc)).toBe(true);
    expect(matchApp("TITLE:*invoice*", doc)).toBe(true);
    expect(matchApp("title:Invoice", doc)).toBe(false);
    expect(matchApp("title:Quarterly*", doc)).toBe(true);
    expect(matchApp("title:*", doc)).toBe(true);
    expect(matchApp("title:", doc)).toBe(false);
  });
  it("is not fooled by regex metacharacters", () => {
    expect(matchApp("a.b*", target("axb.exe"))).toBe(false);
    expect(matchApp("title:*(draft)*", target("x.exe", "Report (draft) v2"))).toBe(true);
    expect(matchApp("title:*[", target("x.exe", "a["))).toBe(true);
  });
  it("ignores empty patterns and tolerates missing titles", () => {
    expect(matchApp("", notepad)).toBe(false);
    expect(matchApp("   ", notepad)).toBe(false);
    expect(matchApp("title:*x*", { app: "a.exe" })).toBe(false);
    expect(matchesAny([], notepad)).toBe(false);
    expect(matchesAny(["x", "notepad"], notepad)).toBe(true);
  });
  it("matches the default sensitive list against real-world targets", () => {
    for (const app of ["1Password.exe", "Bitwarden.exe", "KeePassXC.exe", "consent.exe", "LogonUI.exe", "winlogon.exe", "SecurityAgent", "gnome-keyring"]) {
      expect(matchesAny(DEFAULT_BLOCKED_APPS, target(app)), app).toBe(true);
    }
    expect(matchesAny(DEFAULT_BLOCKED_APPS, target("chrome.exe", "Bitwarden Password Manager - Chrome"))).toBe(true);
    expect(matchesAny(DEFAULT_BLOCKED_APPS, target("explorer.exe", "User Account Control"))).toBe(true);
    expect(matchesAny(DEFAULT_BLOCKED_APPS, notepad)).toBe(false);
  });
  it("recognises terminals", () => {
    for (const app of ["WindowsTerminal.exe", "cmd.exe", "pwsh.exe", "iterm2", "konsole"]) expect(isTerminalTarget(target(app)), app).toBe(true);
    expect(isTerminalTarget(notepad)).toBe(false);
    expect(appKey(target("Notepad.EXE"))).toBe("notepad");
    expect(appKey({ app: "" })).toBe("unknown");
  });
});

describe("actionKind", () => {
  it("classifies every action exactly once", () => {
    for (const action of COMPUTER_ACTIONS) expect(["observe", "pointer", "keyboard", "launch", "clipboard", "uac"]).toContain(actionKind(action));
    expect(actionKind("left_click_drag")).toBe("pointer");
    expect(actionKind("scroll")).toBe("pointer");
    expect(actionKind("hold_key")).toBe("keyboard");
    expect(actionKind("open_application")).toBe("launch");
    expect(actionKind("read_clipboard")).toBe("clipboard");
    for (const action of ["screenshot", "zoom", "cursor_position", "wait", "list_displays", "list_windows"] as ComputerAction[]) {
      expect(isObserveAction(action)).toBe(true);
      expect(actionKind(action)).toBe("observe");
    }
    expect(isObserveAction("left_click")).toBe(false);
  });
});

describe("decideComputerAction hard refusals", () => {
  it("refuses everything when the host is unavailable, before any other rule", () => {
    expect(decide({ hostAvailable: false })).toMatchObject({ kind: "deny", rule: "unavailable" });
    expect(decide({ hostAvailable: false, hostElevated: true })).toMatchObject({ rule: "unavailable" });
  });
  it("allows computer use while OpenCursor is elevated, except on elevated targets (SPEC8b §4)", () => {
    expect(decide({ hostElevated: true }).kind).toBe("allow");
    expect(decide({ hostElevated: true, action: "screenshot", targets: [] }).kind).toBe("allow");
    expect(decide({ hostElevated: true, targets: [target("installer.exe", "Setup", { elevated: true })] })).toMatchObject({ kind: "deny", rule: "elevated" });
  });
  it("refuses denied apps in every approval mode", () => {
    for (const approval of ["ask", "new-apps", "auto"] as const) {
      expect(decide({ s: { approval, deniedApps: ["notepad"] } })).toMatchObject({ kind: "deny", rule: "denied" });
    }
  });
  it("refuses blocked sensitive apps even when they are allowlisted", () => {
    const vault = target("1Password.exe", "1Password");
    expect(decide({ targets: [vault], s: { approval: "auto", allowedApps: ["1password"] } })).toMatchObject({ kind: "deny", rule: "blocked" });
    expect(decide({ targets: [notepad, vault] })).toMatchObject({ kind: "deny", rule: "blocked" });
  });
  it("evaluates denied before blocked, blocked before self, self before terminals, terminals before elevated", () => {
    const all = target("cmd.exe", "x", { isSelf: true, elevated: true });
    const s = { deniedApps: ["cmd"], blockedApps: ["cmd"] };
    expect(decide({ targets: [all], s })).toMatchObject({ rule: "denied" });
    expect(decide({ targets: [all], s: { blockedApps: ["cmd"] } })).toMatchObject({ rule: "blocked" });
    expect(decide({ targets: [all], s: { blockedApps: [] } })).toMatchObject({ rule: "self" });
    expect(decide({ targets: [all], s: { blockedApps: [], allowSelf: true } })).toMatchObject({ rule: "terminal" });
    expect(decide({ targets: [all], s: { blockedApps: [], allowSelf: true, allowTerminals: true } })).toMatchObject({ rule: "elevated" });
    expect(decide({ targets: [all], s: { blockedApps: [], allowSelf: true, allowTerminals: true } , hostElevated: false }).kind).toBe("deny");
  });
  it("refuses OpenCursor itself unless allowed", () => {
    const me = target("opencursor.exe", "OpenCursor", { isSelf: true });
    expect(decide({ targets: [me] })).toMatchObject({ kind: "deny", rule: "self" });
    expect(decide({ targets: [me], s: { allowSelf: true } }).kind).toBe("allow");
  });
  it("refuses terminals unless allowed", () => {
    const term = target("WindowsTerminal.exe", "PowerShell");
    expect(decide({ targets: [term] })).toMatchObject({ kind: "deny", rule: "terminal" });
    expect(decide({ targets: [term], s: { allowTerminals: true } }).kind).toBe("allow");
  });
  it("refuses targets that run elevated", () => {
    expect(decide({ targets: [target("installer.exe", "Setup", { elevated: true })] })).toMatchObject({ kind: "deny", rule: "elevated" });
  });
  it("refuses typing into a password-like field but not clicking or pressing keys", () => {
    const pw = target("chrome.exe", "Sign in", { passwordField: true });
    expect(decide({ action: "type", targets: [pw] })).toMatchObject({ kind: "deny", rule: "password" });
    expect(decide({ action: "left_click", targets: [pw] }).kind).toBe("allow");
    expect(decide({ action: "key", targets: [pw] }).kind).toBe("allow");
  });
  it("lets observe and clipboard actions skip per-app rules", () => {
    const vault = target("1Password.exe");
    expect(decide({ action: "screenshot", targets: [vault] }).kind).toBe("allow");
    expect(decide({ action: "read_clipboard", targets: [vault] }).kind).toBe("allow");
  });
  it("applies the same rules to launch targets", () => {
    expect(decide({ action: "open_application", targets: [target("bitwarden")] })).toMatchObject({ rule: "blocked" });
    expect(decide({ action: "open_application", targets: [target("windowsterminal")] })).toMatchObject({ rule: "terminal" });
  });
  it("only allows Alt+F4 on allowlisted apps", () => {
    expect(decide({ closesWindow: true, action: "key" })).toMatchObject({ kind: "deny", rule: "close" });
    expect(decide({ closesWindow: true, action: "key", s: { allowedApps: ["notepad"] } }).kind).toBe("allow");
    expect(decide({ closesWindow: true, action: "key", targets: [], s: { allowedApps: ["notepad"] } }).kind).toBe("deny");
  });
});

describe("decideComputerAction approval modes", () => {
  const fresh = { sessionConsent: false, consentedApps: new Set<string>() };
  it("ask: first call of a chat raises one session consent, even for a screenshot", () => {
    const first = decide({ action: "screenshot", targets: [], state: fresh });
    expect(first).toMatchObject({ kind: "consent", request: { kind: "session" } });
    expect(decide({ action: "left_click", state: fresh })).toMatchObject({ kind: "consent", request: { kind: "session" } });
    expect(decide({ action: "wait", targets: [], state: fresh }).kind).toBe("allow");
  });
  it("ask: after consent allows without app consent and ignores the allowlist", () => {
    const granted = { sessionConsent: true, consentedApps: new Set<string>() };
    expect(decide({ state: granted, s: { allowedApps: ["calc"] } })).toEqual({ kind: "allow", approval: "none" });
  });
  it("new-apps: raises app consent for the first action on an app outside allowedApps", () => {
    const granted = { sessionConsent: true, consentedApps: new Set<string>() };
    const decision = decide({ state: granted, s: { approval: "new-apps" } });
    expect(decision).toMatchObject({ kind: "consent", request: { kind: "app", app: "notepad.exe", title: "Untitled - Notepad" } });
  });
  it("new-apps: remembered and allowlisted apps do not prompt", () => {
    const remembered = { sessionConsent: true, consentedApps: new Set(["notepad"]) };
    expect(decide({ state: remembered, s: { approval: "new-apps" } }).kind).toBe("allow");
    const granted = { sessionConsent: true, consentedApps: new Set<string>() };
    expect(decide({ state: granted, s: { approval: "new-apps", allowedApps: ["title:*Notepad*"] } }).kind).toBe("allow");
  });
  it("new-apps: consents each app of a pointer action (target under the point and foreground)", () => {
    const granted = { sessionConsent: true, consentedApps: new Set(["notepad"]) };
    const decision = decide({ state: granted, s: { approval: "new-apps" }, targets: [notepad, target("calc.exe", "Calculator")] });
    expect(decision).toMatchObject({ kind: "consent", request: { kind: "app", app: "calc.exe" } });
  });
  it("new-apps: observe actions only need the session consent", () => {
    expect(decide({ action: "screenshot", targets: [], state: { sessionConsent: true, consentedApps: new Set() }, s: { approval: "new-apps" } }).kind).toBe("allow");
  });
  it("auto: never prompts", () => {
    expect(decide({ state: fresh, s: { approval: "auto" } })).toEqual({ kind: "allow", approval: "policy" });
    expect(decide({ state: fresh, action: "screenshot", targets: [], s: { approval: "auto" } }).kind).toBe("allow");
  });
  it("auto: a non-empty allowlist refuses other apps and unknown windows", () => {
    const s = { approval: "auto" as const, allowedApps: ["notepad"] };
    expect(decide({ s }).kind).toBe("allow");
    expect(decide({ s, targets: [target("calc.exe", "Calculator")] })).toMatchObject({ kind: "deny", rule: "allowlist" });
    expect(decide({ s, targets: [notepad, target("calc.exe")] })).toMatchObject({ kind: "deny", rule: "allowlist" });
    expect(decide({ s, targets: [undefined, undefined] })).toMatchObject({ kind: "deny", rule: "unknown" });
    expect(decide({ s, action: "screenshot", targets: [] }).kind).toBe("allow");
  });
  it("refuses keyboard and pointer input when the host could not identify the window (no fail-open)", () => {
    for (const approval of ["auto", "new-apps", "ask"] as const) {
      const state = { sessionConsent: true, consentedApps: new Set<string>() };
      expect(decide({ s: { approval }, action: "type", targets: [undefined], state })).toMatchObject({ kind: "deny", rule: "unknown" });
      expect(decide({ s: { approval }, action: "key", targets: [], state })).toMatchObject({ kind: "deny", rule: "unknown" });
      expect(decide({ s: { approval }, action: "left_click", targets: [undefined], state })).toMatchObject({ kind: "deny", rule: "unknown" });
      // a drag whose end point is unknown is refused even when the start is known
      expect(decide({ s: { approval }, action: "left_click_drag", targets: [notepad, undefined], state })).toMatchObject({ kind: "deny", rule: "unknown" });
    }
    expect(decide({ action: "screenshot", targets: [undefined], s: { approval: "auto" } }).kind).toBe("allow");
  });
  it("always refuses the system launcher hosts, even when the blocked list was edited", () => {
    const start = target("SearchHost.exe", "Search");
    expect(decide({ action: "type", targets: [start], s: { blockedApps: [], approval: "auto" } })).toMatchObject({ kind: "deny", rule: "blocked" });
    expect(decide({ action: "left_click", targets: [target("StartMenuExperienceHost.exe", "Start")], s: { blockedApps: [] } })).toMatchObject({ kind: "deny", rule: "blocked" });
  });
  it("treats Task Manager, regedit and IDEs as command surfaces unless terminals are allowed", () => {
    for (const app of ["taskmgr.exe", "regedit.exe", "Code.exe", "cursor.exe", "idea64.exe"]) {
      expect(decide({ action: "left_click", targets: [target(app, "x")] }), app).toMatchObject({ kind: "deny", rule: "terminal" });
      expect(decide({ action: "left_click", targets: [target(app, "x")], s: { allowTerminals: true } }).kind, app).not.toBe("deny");
    }
  });
  it("blocks Windows Settings and credential prompts by default", () => {
    expect(matchesAny(DEFAULT_BLOCKED_APPS, { app: "systemsettings.exe", title: "Settings" })).toBe(true);
    expect(matchesAny(DEFAULT_BLOCKED_APPS, { app: "applicationframehost.exe", title: "Settings" })).toBe(true);
    expect(matchesAny(DEFAULT_BLOCKED_APPS, { app: "credentialuibroker.exe", title: "" })).toBe(true);
    expect(matchesAny(DEFAULT_BLOCKED_APPS, { app: "chrome.exe", title: "Settings - Google Chrome" })).toBe(false);
  });
});


// L10: window identity for the allowed apps list. The helper reports the full image path; an entry only counts for a program under a trusted install folder.
describe("allowedApps matches by image path on Windows", () => {
  /** Written with forward slashes for readability; the policy sees Windows paths. */
  const win = (value: string): string => value.replace(/\//g, "\\");
  const env = { ProgramFiles: win("C:/Program Files"), "ProgramFiles(x86)": win("C:/Program Files (x86)"), SystemRoot: win("C:/Windows"), LOCALAPPDATA: win("C:/Users/me/AppData/Local") };
  const granted = { sessionConsent: true, consentedApps: new Set<string>() };
  const trusted = target("notepad.exe", "Untitled", { path: win("C:/Windows/System32/notepad.exe") });
  const planted = target("notepad.exe", "Untitled", { path: win("C:/Users/me/Downloads/notepad.exe") });
  const withEnv = <T>(fn: () => T): T => {
    const keys = Object.keys(env) as Array<keyof typeof env>;
    const saved = keys.map(key => [key, process.env[key]] as const);
    for (const key of keys) process.env[key] = env[key];
    try { return fn(); } finally { for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
  };

  it("trusts %ProgramFiles%, %ProgramFiles(x86)%, %SystemRoot% and %LOCALAPPDATA%/Programs only", () => {
    expect(trustedImageRoots(env)).toEqual([win("C:/Program Files"), win("C:/Program Files (x86)"), win("C:/Windows"), win("C:/Users/me/AppData/Local/Programs")]);
    for (const ok of ["C:/Program Files/App/app.exe", "c:/program files (x86)/App/app.exe", "C:/Windows/System32/calc.exe", "C:/Users/me/AppData/Local/Programs/Tool/tool.exe"]) {
      expect(isTrustedImagePath(win(ok), env), ok).toBe(true);
    }
    for (const bad of ["", undefined, "C:/Users/me/Downloads/notepad.exe", "C:/Program Files Evil/x.exe", "C:/Program Files/../Users/me/x.exe", "C:/Users/me/AppData/Local/Temp/x.exe", "D:/Program Files/x.exe", "//server/share/Program Files/x.exe"]) {
      expect(isTrustedImagePath(bad === undefined ? bad : win(bad), env), String(bad)).toBe(false);
    }
  });
  it("a name match from a trusted folder is trusted, from anywhere else or with an unreadable path it is untrusted, and without a path (macOS, Linux) the name decides", () => {
    withEnv(() => {
      expect(allowedMatch(["notepad"], trusted)).toBe("trusted");
      expect(allowedMatch(["notepad"], planted)).toBe("untrusted");
      expect(allowedMatch(["notepad"], target("notepad.exe", "x", { path: "" }))).toBe("untrusted");
      expect(allowedMatch(["notepad"], notepad)).toBe("trusted");
      expect(allowedMatch(["calc"], planted)).toBe("none");
    });
  });
  it("auto: an allowed name running from an untrusted folder falls back to asking, once per chat", () => {
    withEnv(() => {
      const s = { approval: "auto" as const, allowedApps: ["notepad"] };
      expect(decide({ s, targets: [trusted, trusted] }).kind).toBe("allow");
      expect(decide({ s, targets: [planted, planted], state: granted })).toMatchObject({ kind: "consent", request: { kind: "app", app: "notepad.exe" } });
      expect(decide({ s, targets: [planted, planted], state: { sessionConsent: true, consentedApps: new Set(["notepad"]) } }).kind).toBe("allow");
      // a name that is not listed at all is still refused outright
      expect(decide({ s, targets: [target("calc.exe", "Calculator", { path: win("C:/Windows/System32/calc.exe") })] })).toMatchObject({ kind: "deny", rule: "allowlist" });
    });
  });
  it("new-apps: an untrusted-path match does not count as allowlisted", () => {
    withEnv(() => {
      const s = { approval: "new-apps" as const, allowedApps: ["notepad"] };
      expect(decide({ s, targets: [trusted, trusted], state: granted }).kind).toBe("allow");
      expect(decide({ s, targets: [planted, planted], state: granted })).toMatchObject({ kind: "consent", request: { kind: "app", app: "notepad.exe" } });
    });
  });
  it("Alt+F4 only counts allowlisted apps from a trusted folder", () => {
    withEnv(() => {
      const s = { allowedApps: ["notepad"] };
      expect(decide({ closesWindow: true, action: "key", s, targets: [trusted] }).kind).toBe("allow");
      expect(decide({ closesWindow: true, action: "key", s, targets: [planted] })).toMatchObject({ kind: "deny", rule: "close" });
    });
  });
  it("deny and blocked entries keep matching by name, wherever the program runs", () => {
    withEnv(() => {
      expect(decide({ s: { deniedApps: ["notepad"] }, targets: [planted, planted] })).toMatchObject({ kind: "deny", rule: "denied" });
      expect(decide({ s: { blockedApps: ["notepad"] }, targets: [planted, planted] })).toMatchObject({ kind: "deny", rule: "blocked" });
    });
  });
});

// L11: the launcher block list.
describe("launcher block list", () => {
  it("includes explorer.exe, which hosts the Windows Run dialog and shell windows", () => {
    expect(LAUNCHER_APPS).toContain("explorer.exe");
    expect(decide({ action: "type", targets: [target("explorer.exe", "File Explorer")], s: { blockedApps: [] } })).toMatchObject({ kind: "deny", rule: "blocked" });
    expect(decide({ action: "left_click", targets: [target("explorer.exe", "")], s: { blockedApps: [], approval: "auto" } })).toMatchObject({ kind: "deny", rule: "blocked" });
    // the switch still turns the guard off
    expect(decide({ action: "left_click", targets: [target("explorer.exe", "File Explorer")], s: { blockedApps: [], blockLaunchers: false } }).kind).toBe("allow");
  });
});
