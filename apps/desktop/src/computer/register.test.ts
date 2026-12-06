/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_COMPUTER_USE, type ComputerUseConfig } from "@opencursor/core/agent/computer/types";
import { normalizeComputerUse, setUacProvisioned } from "@opencursor/core/agent/computer/settings";

const mocks = vi.hoisted(() => ({
  execFileSync: vi.fn(),
  controlling: { value: false },
  applySettings: vi.fn(),
}));

vi.mock("node:child_process", async importOriginal => ({ ...(await importOriginal<typeof import("node:child_process")>()), execFileSync: mocks.execFileSync }));
vi.mock("electron", () => ({
  app: { getAppMetrics: () => [] }, clipboard: {}, dialog: {}, globalShortcut: { register: vi.fn(), unregister: vi.fn() },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn(), on: vi.fn() }, systemPreferences: {}, BrowserWindow: class {}, screen: {},
}));
vi.mock("./capture", () => ({ electronScreen: () => ({}) }));
vi.mock("./host", () => ({
  createComputerHost: () => ({
    applySettings: mocks.applySettings, runtimeState: () => ({ controlling: mocks.controlling.value }), emergencyStop: async () => undefined,
    dispose: async () => undefined, displays: async () => [], onDisplaysChanged: undefined,
  }),
}));

const { registerComputer } = await import("./register");

const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
const setPlatform = (value: string) => Object.defineProperty(process, "platform", { ...platformDescriptor, value });

type Listener = () => void;
function featureStore(initial: Partial<ComputerUseConfig> = {}) {
  let value = { computerUse: { ...DEFAULT_COMPUTER_USE, ...initial } as ComputerUseConfig };
  const listeners = new Set<Listener>();
  return {
    get: () => value,
    set: async (patch: { computerUse: ComputerUseConfig }) => { value = { ...value, ...patch }; listeners.forEach(listener => listener()); },
    onDidChange: (listener: Listener) => { listeners.add(listener); return { dispose: () => { listeners.delete(listener); } }; },
    /** What the settings webview or a content-reachable writer does: the stored object changes behind the app's back. */
    external(patch: Partial<ComputerUseConfig>) { value = { ...value, computerUse: { ...value.computerUse, ...patch } }; listeners.forEach(listener => listener()); },
  };
}

async function register(initial: Partial<ComputerUseConfig> = {}) {
  const features = featureStore(initial);
  const dispose = registerComputer({ host: {} as never, features: features as never, storageDir: "C:\\data", window: () => ({}) as never, isElevated: () => false, smoke: true });
  return { features, dispose };
}

beforeEach(() => { mocks.execFileSync.mockReset(); mocks.applySettings.mockReset(); mocks.controlling.value = false; setUacProvisioned(false); });
afterEach(() => { Object.defineProperty(process, "platform", platformDescriptor); setUacProvisioned(false); });

describe("unattended UAC provisioning comes from the administrator-only policy key (H4)", () => {
  const regOutput = (value: string) => `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\OpenCursor\r\n    UacUnattended    REG_DWORD    ${value}\r\n\r\n`;

  it("reads HKLM\\SOFTWARE\\Policies\\OpenCursor with reg.exe by absolute path, argv only and no shell, before settings are normalised", async () => {
    setPlatform("win32");
    mocks.execFileSync.mockReturnValue(regOutput("0x1"));
    const { dispose } = await register();
    expect(mocks.execFileSync).toHaveBeenCalledTimes(1);
    const [file, args, options] = mocks.execFileSync.mock.calls[0] as [string, string[], Record<string, unknown>];
    expect(file).toMatch(/[\\/]System32[\\/]reg\.exe$/i);
    expect(/^[A-Za-z]:[\\/]/.test(file) || file.startsWith("/")).toBe(true);
    expect(args).toEqual(["query", "HKLM\\SOFTWARE\\Policies\\OpenCursor", "/v", "UacUnattended"]);
    expect(options).toMatchObject({ windowsHide: true, timeout: 5000, encoding: "utf8" });
    expect(options.shell).toBeUndefined();
    expect(normalizeComputerUse({ uacPrompts: "allow" })).toMatchObject({ uacUnattended: true, uacPrompts: "allow" });
    await dispose();
  });

  it("is off for anything but a DWORD of 1: zero, a missing key, a failing reg.exe or a non-Windows platform", async () => {
    setPlatform("win32");
    for (const out of [regOutput("0x0"), regOutput("0x10"), regOutput("0x2"), "", "ERROR: The system was unable to find the specified registry key or value."]) {
      mocks.execFileSync.mockReturnValue(out);
      await (await register()).dispose();
      expect(normalizeComputerUse({ uacPrompts: "allow", uacUnattended: true }).uacUnattended, out).toBe(false);
    }
    mocks.execFileSync.mockImplementation(() => { throw new Error("exit code 1"); });
    await (await register()).dispose();
    expect(normalizeComputerUse({ uacPrompts: "allow", uacUnattended: true })).toMatchObject({ uacUnattended: false, uacPrompts: "off" });
    // a stale provisioned flag from an earlier registration is cleared again
    mocks.execFileSync.mockReturnValue(regOutput("0x1"));
    await (await register()).dispose();
    expect(normalizeComputerUse({ uacPrompts: "allow" }).uacUnattended).toBe(true);
    setPlatform("linux");
    mocks.execFileSync.mockClear();
    await (await register()).dispose();
    expect(mocks.execFileSync).not.toHaveBeenCalled();
    expect(normalizeComputerUse({ uacPrompts: "allow", uacUnattended: true }).uacUnattended).toBe(false);
  });
});

describe("settings that fence a run in cannot be changed while it controls the computer (H4 step 4)", () => {
  const fenced: Array<[keyof ComputerUseConfig, unknown, unknown]> = [
    ["uacPrompts", "ask", "allow"], ["uacAcknowledged", false, true], ["allowSelf", false, true], ["allowTerminals", false, true], ["blockPasswordFields", true, false],
  ];

  it.each(fenced)("reverts a change to %s while controlling and accepts it when idle", async (key, before, after) => {
    const { features, dispose } = await register({ [key]: before } as Partial<ComputerUseConfig>);
    mocks.controlling.value = true;
    features.external({ [key]: after } as Partial<ComputerUseConfig>);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(features.get().computerUse[key]).toBe(before);
    expect(mocks.applySettings.mock.calls.at(-1)![0]).toMatchObject({ [key]: before });
    // the same change while nothing is running is the user's own and goes through
    mocks.controlling.value = false;
    features.external({ [key]: after } as Partial<ComputerUseConfig>);
    expect(features.get().computerUse[key]).toBe(after);
    expect(mocks.applySettings.mock.calls.at(-1)![0]).toMatchObject({ [key]: after });
    await dispose();
  });

  it("reverts only the fenced fields: other edits made at the same time are kept", async () => {
    const { features, dispose } = await register({ maxEdge: 1280 });
    mocks.controlling.value = true;
    features.external({ allowTerminals: true, maxEdge: 900 });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(features.get().computerUse).toMatchObject({ allowTerminals: false, maxEdge: 900 });
    await dispose();
  });

  it("still reverts a switch into Full access while controlling, restoring the previous approval mode", async () => {
    const { features, dispose } = await register({ approval: "auto" });
    mocks.controlling.value = true;
    features.external({ approval: "full", fullAccessAcknowledged: true });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(features.get().computerUse).toMatchObject({ approval: "auto", fullAccessAcknowledged: false });
    mocks.controlling.value = false;
    features.external({ approval: "full", fullAccessAcknowledged: true });
    expect(features.get().computerUse.approval).toBe("full");
    await dispose();
  });

  it("an unrelated change while controlling is applied as before", async () => {
    const { features, dispose } = await register();
    mocks.controlling.value = true;
    features.external({ maxEdge: 800 });
    expect(features.get().computerUse.maxEdge).toBe(800);
    expect(mocks.applySettings.mock.calls.at(-1)![0]).toMatchObject({ maxEdge: 800 });
    await dispose();
  });
});
