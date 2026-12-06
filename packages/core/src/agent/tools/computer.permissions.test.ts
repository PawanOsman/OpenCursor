/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runComputer } from "./computer";
import type { ToolContext } from "./types";
import { setComputerHost } from "../computer/registry";
import { resetComputerRuns } from "../computer/runState";
import { FakeComputerHost } from "../computer/fakeHost";
import { COMPUTER_ACTIONS, DEFAULT_COMPUTER_USE, type ComputerAction, type ComputerConsent, type ComputerConsentRequest, type ComputerPermission, type ComputerRunOptions, type ComputerUseConfig } from "../computer/types";

vi.mock("vscode", () => ({ workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) } }));

let host: FakeComputerHost;
let settings: ComputerUseConfig;
let consent: ReturnType<typeof vi.fn<(request: ComputerConsentRequest, signal: AbortSignal) => Promise<ComputerConsent>>>;
let opts: ComputerRunOptions;

const allow = Object.fromEntries(COMPUTER_ACTIONS.map(action => [action, "allow"])) as Record<ComputerAction, ComputerPermission>;
const base = (patch: Partial<ComputerUseConfig> = {}): ComputerUseConfig =>
  ({ ...DEFAULT_COMPUTER_USE, enabled: true, approval: "auto", stepDelayMs: 0, autoScreenshot: "always", blockedApps: [...DEFAULT_COMPUTER_USE.blockedApps], permissions: { ...allow }, ...patch });
const withPerm = (action: ComputerAction, value: ComputerPermission, patch: Partial<ComputerUseConfig> = {}) => base({ permissions: { ...allow, [action]: value }, ...patch });
const full = { approval: "full", fullAccessAcknowledged: true } as const;
const ctx = (): ToolContext => ({ todos: [], computer: opts }) as ToolContext;
const run = (input: unknown) => runComputer(input, undefined, ctx());

function setup(patch: Partial<ComputerUseConfig> = {}, hostOptions: ConstructorParameters<typeof FakeComputerHost>[0] = {}) {
  settings = base(patch);
  host = new FakeComputerHost(hostOptions);
  setComputerHost(host);
  consent = vi.fn(async () => "once" as ComputerConsent);
  opts = { runKey: "perm-chat", getSettings: () => settings, requestConsent: consent, stopRun: vi.fn() };
}

beforeEach(() => setup());
afterEach(() => { resetComputerRuns(); setComputerHost(undefined); });

// uac_respond has its own rules and tests (computer.uac.test.ts).
const INPUTS: Record<Exclude<ComputerAction, "uac_respond">, Record<string, unknown>> = {
  screenshot: {}, zoom: { region: [0, 0, 100, 100] }, cursor_position: {},
  mouse_move: { coordinate: [10, 10] }, left_click: { coordinate: [10, 10] }, right_click: { coordinate: [10, 10] }, middle_click: { coordinate: [10, 10] },
  double_click: { coordinate: [10, 10] }, triple_click: { coordinate: [10, 10] }, left_mouse_down: {}, left_mouse_up: {},
  left_click_drag: { start_coordinate: [5, 5], coordinate: [10, 10] }, scroll: {},
  type: { text: "a" }, key: { text: "a" }, hold_key: { text: "a", duration: 0.1 }, wait: { duration: 0.1 },
  list_displays: {}, list_windows: {}, focus_window: { window: "0x10" }, open_application: { app: "Notepad" },
  read_clipboard: {}, write_clipboard: { text: "x" },
};

describe("every action honours its permission through the tool", () => {
  for (const action of COMPUTER_ACTIONS.filter((a): a is Exclude<ComputerAction, "uac_respond"> => a !== "uac_respond")) {
    describe(action, () => {
      it("deny: refused before anything reaches the host, and audited as denied", async () => {
        await run({ action: "screenshot" });
        settings = withPerm(action, "deny");
        host.calls.length = 0;
        host.auditLog.length = 0;
        const result = await run({ action, ...INPUTS[action] });
        expect(result.output).toMatch(/^error: not allowed: .*turned off in Settings > Computer use/);
        expect(host.calls.filter(c => c.method === "input" || c.method === "clipboard.read" || c.method === "clipboard.write" || c.method === "focusWindow" || c.method === "openApplication")).toEqual([]);
        expect(host.auditLog.at(-1)).toMatchObject({ action, result: "denied" });
      });
      it("allow: runs without a card", async () => {
        await run({ action: "screenshot" });
        settings = withPerm(action, "allow");
        const result = await run({ action, ...INPUTS[action] });
        expect(result.output).not.toMatch(/^error:/);
        expect(consent).not.toHaveBeenCalled();
      });
      it("ask: shows one card; allowing runs it once, denying refuses it", async () => {
        await run({ action: "screenshot" });
        settings = withPerm(action, "ask");
        const ok = await run({ action, ...INPUTS[action] });
        expect(ok.output).not.toMatch(/^error:/);
        expect(consent).toHaveBeenCalledTimes(1);
        expect(consent.mock.calls[0][0]).toMatchObject({ kind: "action" });
        expect(consent.mock.calls[0][0].detail).toMatch(/^Allow /);
        expect(host.auditLog.at(-1)).toMatchObject({ action, result: "ok", approval: "consent" });
        consent.mockResolvedValueOnce("deny");
        const refused = await run({ action, ...INPUTS[action] });
        expect(refused.output).toMatch(new RegExp(`^error: not allowed: the user did not allow the "${action}" action`));
        expect(consent).toHaveBeenCalledTimes(2);
      });
    });
  }
  it("an ask on one action is asked again on the next call (allow is per call, not remembered)", async () => {
    settings = withPerm("type", "ask");
    await run({ action: "screenshot" });
    await run({ action: "type", text: "a" });
    await run({ action: "type", text: "b" });
    expect(consent).toHaveBeenCalledTimes(2);
  });
  it("mode ask leaves the card of an input action to the loop (no second card here)", async () => {
    settings = withPerm("type", "ask", { approval: "ask" });
    consent.mockImplementation(async request => (request.kind === "session" ? "once" : "deny"));
    await run({ action: "screenshot" });
    const result = await run({ action: "type", text: "a" });
    expect(result.output).not.toMatch(/^error:/);
    expect(consent.mock.calls.every(([request]) => request.kind === "session")).toBe(true);
  });
  it("deny wins over an ask in the allowed list scenario and over the allowed apps list", async () => {
    settings = withPerm("left_click", "deny", { allowedApps: ["notepad"] });
    await run({ action: "screenshot" });
    expect((await run({ action: "left_click", coordinate: [10, 10] })).output).toMatch(/turned off/);
  });
});

describe("policy toggles through the tool", () => {
  it("a Windows key chord needs blockWinKeys off", async () => {
    expect((await run({ action: "key", text: "win+r" })).output).toMatch(/not allowed|launcher shortcuts/);
    settings = base({ blockWinKeys: false });
    await run({ action: "key", text: "win+r" });
    expect(host.calls.find(c => c.method === "input")?.arg).toMatchObject({ kind: "key", keys: ["meta", "r"] });
  });
  it("dangerous chords need blockDangerousChords off", async () => {
    expect((await run({ action: "key", text: "ctrl+alt+t" })).output).toMatch(/^error:/);
    settings = base({ blockDangerousChords: false });
    expect((await run({ action: "key", text: "ctrl+alt+t" })).output).not.toMatch(/^error:/);
  });
  it("Alt+F4 needs the allowed list unless closeNeedsAllowlist is off", async () => {
    expect((await run({ action: "key", text: "alt+f4" })).output).toMatch(/allowed apps list/);
    settings = base({ closeNeedsAllowlist: false });
    expect((await run({ action: "key", text: "alt+f4" })).output).not.toMatch(/^error:/);
  });
  it("maxTypeChars, maxScrollTicks, maxWaitSeconds and maxHoldSeconds cap single calls", async () => {
    settings = base({ maxTypeChars: 5, maxScrollTicks: 2, maxWaitSeconds: 1, maxHoldSeconds: 1 });
    expect((await run({ action: "type", text: "123456" })).output).toMatch(/longer than 5 characters/);
    expect((await run({ action: "type", text: "12345" })).output).not.toMatch(/^error:/);
    await run({ action: "scroll", scroll_amount: 40 });
    expect(host.calls.filter(c => c.method === "input").at(-1)?.arg).toMatchObject({ kind: "scroll", dy: 2 });
    await run({ action: "hold_key", text: "a", duration: 8 });
    expect(host.calls.filter(c => c.method === "input").at(-1)?.arg).toMatchObject({ kind: "hold", durationMs: 1000 });
  });
  it("maskProtectedApps off sends no mask and shows protected windows", async () => {
    host.windowList = [...host.windowList, { id: "0x20", pid: 2, app: "1Password.exe", title: "Vault", bounds: { x: 0, y: 0, width: 10, height: 10 }, focused: false, minimized: false }];
    settings = base({ maskProtectedApps: false });
    await run({ action: "screenshot" });
    expect(host.captures[0].mask).toEqual([]);
    expect((await run({ action: "list_windows" })).output).toContain("1Password");
  });
  it("auditLog off writes nothing", async () => {
    settings = base({ auditLog: false });
    await run({ action: "screenshot" });
    await run({ action: "left_click", coordinate: [10, 10] });
    expect(host.auditLog).toEqual([]);
    settings = base();
    await run({ action: "screenshot" });
    expect(host.auditLog).toHaveLength(1);
  });
});

describe("Full access through the tool", () => {
  it("an unconfirmed Full access is still restricted", async () => {
    setup({ approval: "full", fullAccessAcknowledged: false, permissions: { ...allow, type: "deny" } });
    expect((await run({ action: "type", text: "a" })).output).toMatch(/turned off/);
  });
  it("types and clicks in protected apps, terminals, launchers and OpenCursor itself", async () => {
    for (const target of [
      { app: "1password.exe", title: "Vault", pid: 5, windowId: "0x30" },
      { app: "windowsterminal.exe", title: "Terminal", pid: 6, windowId: "0x31" },
      { app: "searchhost.exe", title: "Search", pid: 7, windowId: "0x32" },
      { app: "opencursor.exe", title: "OpenCursor", pid: 8, windowId: "0x33", isSelf: true },
    ]) {
      setup({ ...full, deniedApps: ["opencursor"], permissions: { ...allow, left_click: "deny", type: "deny" } }, { target, foreground: target });
      await run({ action: "screenshot" });
      expect((await run({ action: "left_click", coordinate: [10, 10] })).output, target.app).not.toMatch(/^error:/);
      expect((await run({ action: "type", text: "hello" })).output, target.app).not.toMatch(/^error:/);
      expect(consent).not.toHaveBeenCalled();
    }
  });
  it("types into a password field", async () => {
    setup(full, { foreground: { app: "app.exe", title: "Login", pid: 9, passwordField: true } });
    expect((await run({ action: "type", text: "hunter2" })).output).not.toMatch(/^error:/);
  });
  it("presses Win+R, Ctrl+Alt+T and Alt+F4", async () => {
    setup(full);
    for (const text of ["win+r", "ctrl+alt+t", "alt+f4", "ctrl+escape"]) expect((await run({ action: "key", text })).output, text).not.toMatch(/^error:/);
    expect(host.calls.filter(c => c.method === "input").map(c => (c.arg as { keys: string[] }).keys.join("+"))).toEqual(["meta+r", "ctrl+alt+t", "alt+f4", "ctrl+escape"]);
  });
  it("still refuses the emergency-stop chord", async () => {
    setup(full);
    expect((await run({ action: "key", text: "ctrl+alt+shift+backspace" })).output).toMatch(/emergency stop/);
  });
  it("ignores the rate and run limits", async () => {
    setup({ ...full, maxActionsPerRun: 2, maxActionsPerMinute: 2 });
    for (let i = 0; i < 6; i++) expect((await run({ action: "screenshot" })).output).not.toMatch(/limit reached/);
    setup({ maxActionsPerRun: 2 });
    await run({ action: "screenshot" });
    await run({ action: "screenshot" });
    expect((await run({ action: "screenshot" })).output).toMatch(/action limit reached/);
  });
  it("lifts the per-call caps down to the technical ceilings", async () => {
    setup({ ...full, maxTypeChars: 5 });
    expect((await run({ action: "type", text: "x".repeat(100) })).output).not.toMatch(/^error:/);
    expect((await run({ action: "type", text: "x".repeat(4001) })).output).toMatch(/^error:/);
  });
  it("never asks for consent and audits every action as 'full' even when the audit log is off", async () => {
    setup({ ...full, auditLog: false, deniedApps: ["notepad"] });
    await run({ action: "screenshot" });
    await run({ action: "left_click", coordinate: [10, 10] });
    expect(consent).not.toHaveBeenCalled();
    expect(host.auditLog.map(entry => [entry.action, entry.result, entry.approval])).toEqual([["screenshot", "ok", "full"], ["left_click", "ok", "full"]]);
  });
  it("does not mask protected apps in screenshots or hide them from window lists", async () => {
    setup(full);
    host.windowList = [...host.windowList, { id: "0x20", pid: 2, app: "1Password.exe", title: "Vault", bounds: { x: 0, y: 0, width: 10, height: 10 }, focused: false, minimized: false }];
    await run({ action: "screenshot" });
    expect(host.captures[0].mask).toEqual([]);
    expect((await run({ action: "list_windows" })).output).toContain("1Password");
  });
  it("opens any application and uses the clipboard even with the defaults denied", async () => {
    setup({ ...full, permissions: { ...DEFAULT_COMPUTER_USE.permissions } }, { target: { app: "windowsterminal.exe", title: "Terminal", pid: 6, windowId: "0x31" } });
    expect((await run({ action: "open_application", app: "Windows Terminal" })).output).toContain("Opened Windows Terminal");
    expect((await run({ action: "write_clipboard", text: "x" })).output).toContain("Wrote 1 characters");
  });
  it("keeps the master switch, container mode and the emergency stop", async () => {
    setup({ ...full, enabled: false });
    expect((await run({ action: "screenshot" })).output).toMatch(/turned off in Settings/);
    setup(full);
    await run({ action: "screenshot" });
    await host.emergencyStop("test");
    expect((await run({ action: "left_click", coordinate: [10, 10] })).output).toMatch(/stopped by the user/);
  });
});

describe("automatic follow-up captures obey the screenshot and list_windows permissions", () => {
  it("screenshot deny: a click returns neither an image nor the window list", async () => {
    await run({ action: "screenshot" });
    settings = base({ permissions: { ...allow, screenshot: "deny", zoom: "deny" } });
    const result = await run({ action: "left_click", coordinate: [10, 10] });
    expect(result.output).not.toMatch(/^error:/);
    expect(result.image).toBeUndefined();
    expect(result.output).not.toContain("Windows:");
    const key = await run({ action: "key", text: "a" });
    expect(key.image).toBeUndefined();
    expect(key.output).not.toContain("Windows:");
  });
  it("screenshot ask: no automatic capture until the user approved a screenshot in this run", async () => {
    await run({ action: "screenshot" });
    settings = base({ permissions: { ...allow, screenshot: "ask" } });
    expect((await run({ action: "left_click", coordinate: [10, 10] })).image).toBeUndefined();
    expect(consent).not.toHaveBeenCalled();
    const shot = await run({ action: "screenshot" });
    expect(consent).toHaveBeenCalledTimes(1);
    expect(shot.image).toBeDefined();
    expect((await run({ action: "left_click", coordinate: [10, 10] })).image).toBeDefined();
  });
  it("list_windows deny: screenshot text leaves the window list out", async () => {
    settings = base({ permissions: { ...allow, list_windows: "deny" } });
    const shot = await run({ action: "screenshot" });
    expect(shot.image).toBeDefined();
    expect(shot.output).not.toContain("Windows:");
    expect(shot.output).not.toContain("Untitled - Notepad");
  });
});

describe("opening an application", () => {
  it("open allow with focus_window deny: the opened app is still controlled and captured", async () => {
    setup({ permissions: { ...allow, focus_window: "deny", open_application: "allow" } });
    const result = await run({ action: "open_application", app: "Notepad" });
    expect(result.output).toContain("Opened Notepad; its window is");
    expect(result.output).not.toContain("will not be controlled");
    expect(result.image).toBeDefined();
  });
  it("open allow still refuses an opened app that is on the denied list", async () => {
    setup({ deniedApps: ["notepad"], permissions: { ...allow, focus_window: "deny", open_application: "allow" } });
    const result = await run({ action: "open_application", app: "Notepad" });
    expect(result.output).toContain("denied apps list");
  });
});

describe("window screenshots of protected apps", () => {
  it("are refused even when masking is turned off", async () => {
    setup({ deniedApps: ["notepad"], maskProtectedApps: false });
    await run({ action: "screenshot" });
    const result = await run({ action: "screenshot", window: "0x10" });
    expect(result.output).toMatch(/not allowed: .*protected and cannot be captured/);
  });
});
