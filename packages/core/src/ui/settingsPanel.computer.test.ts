/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  receive: undefined as ((message: Record<string, unknown>) => Promise<void>) | undefined,
  postMessage: vi.fn(),
}));

vi.mock("vscode", () => ({
  ViewColumn: { One: 1 },
  Uri: { joinPath: () => "icon" },
  env: {},
  window: { showWarningMessage: vi.fn(), createWebviewPanel: () => ({
    webview: { html: "", postMessage: fixture.postMessage, onDidReceiveMessage: (callback: typeof fixture.receive) => { fixture.receive = callback; return { dispose() {} }; } },
    onDidDispose: () => ({ dispose() {} }), dispose() {}, reveal() {},
  }) },
}));
vi.mock("../agent/oauth", () => ({ getStatus: () => ({ accounts: [], errors: {} }), onOAuthStatus: () => ({ dispose() {} }) }));
vi.mock("../stores/settingsManager", () => ({ DEFAULT_SETTINGS: {} }));
vi.mock("../agent/provider", () => ({ listModels: vi.fn() }));
vi.mock("./webviewHtml", () => ({ renderWebviewHtml: () => "<html></html>", webviewResourceRoots: () => [] }));
vi.mock("../stores/featureStore", () => ({ MODEL_CATALOG: [], PROVIDER_PRESETS: {}, getProviderApiKeys: () => [] }));
vi.mock("../context/workspaceContext", () => ({ listRules: vi.fn(), listSkills: vi.fn() }));
vi.mock("../integrations/mcpClient", () => ({ mcpManager: { status: () => [], sync: vi.fn(async () => {}) } }));
vi.mock("../agent/personas", () => ({ BUILTIN_PERSONAS: [] }));
vi.mock("../agent/semanticIndex", () => ({ onIndexStatus: () => () => {} }));
vi.mock("../agent/docsIndex", () => ({ onDocsStatus: () => () => {} }));
vi.mock("../context/workspaceUtils", () => ({ getWorkspaceRoot: vi.fn(), findWorkspaceRoot: vi.fn() }));
vi.mock("../agent/llamacpp", () => ({ onLlamacppStatus: () => ({ dispose() {} }) }));
vi.mock("../agent/ollama", () => ({ onOllamaStatus: () => ({ dispose() {} }) }));
vi.mock("../stores/usageStore", () => ({ getUsage: () => ({}), onUsageChanged: () => () => {} }));
vi.mock("../integrations/externalHooks", () => ({}));
vi.mock("../stores/modelRegistry", () => ({ onAllModels: () => () => {}, getAllModels: () => null, refreshAllModels: async () => undefined, updateSourceModels: () => undefined, scopeModelId: (id: string) => id }));

import { SettingsPanel } from "./settingsPanel";
import { setComputerHost } from "../agent/computer/registry";
import { FakeComputerHost } from "../agent/computer/fakeHost";
import { COMPUTER_LIMITS, type ComputerAuditEntry } from "../agent/computer/types";

const send = (message: Record<string, unknown>) => fixture.receive!(message);
const replies = (type: string) => fixture.postMessage.mock.calls.map(([m]) => m).filter((m: { type: string }) => m.type === type);
const last = (type: string) => replies(type).at(-1);
const entry = (n: number): ComputerAuditEntry => ({ at: n, action: "screenshot", summary: "Screenshot", result: "ok", durationMs: 1 });

beforeEach(() => {
  vi.clearAllMocks();
  SettingsPanel.createOrShow({ extensionUri: "extension" } as never, {} as never, { get: () => ({ providers: [] }) } as never);
});
afterEach(() => { SettingsPanel.currentPanel?.dispose(); setComputerHost(undefined); });

describe("Computer use settings messages without a host (VS Code)", () => {
  it("reports that computer use is available in OpenCursor Desktop only and never throws", async () => {
    await send({ type: "computerStatus" });
    expect(last("computerStatus")).toEqual({ type: "computerStatus", status: { available: false, reason: "Computer use is available in OpenCursor Desktop only." } });
    await send({ type: "computerTest", requestId: "r1" });
    expect(last("computerTestResult")).toEqual({ type: "computerTestResult", requestId: "r1", error: "Computer use is available in OpenCursor Desktop only." });
    await send({ type: "computerDisplays" });
    expect(last("computerDisplays")).toEqual({ type: "computerDisplays", displays: [] });
    await send({ type: "computerAuditGet" });
    expect(last("computerAudit")).toEqual({ type: "computerAudit", entries: [] });
    await send({ type: "computerAuditClear" });
    await send({ type: "computerPickFolder", requestId: "r2" });
    expect(last("computerFolder")).toEqual({ type: "computerFolder", requestId: "r2", path: undefined });
    await send({ type: "computerEmergencyStop" });
  });
});

describe("a Computer use page that is open while the chat changes the settings", () => {
  it("is sent fresh features, so its next save cannot revert the change", async () => {
    SettingsPanel.currentPanel?.dispose();
    let listener: () => void = () => {};
    let computerUse: unknown = { enabled: true, approval: "new-apps", allowedApps: [] };
    const store = { get: () => ({ providers: [], computerUse }), onDidChange: (l: () => void) => { listener = l; return { dispose() {} }; } };
    SettingsPanel.createOrShow({ extensionUri: "extension" } as never, {} as never, store as never);
    fixture.postMessage.mockClear();
    // "Always allow ocrun.exe" on an approval card in the chat
    computerUse = { enabled: true, approval: "new-apps", allowedApps: ["ocrun.exe"] };
    listener();
    await vi.waitFor(() => expect(last("features")?.features.computerUse.allowedApps).toEqual(["ocrun.exe"]));
    // changes outside computerUse do not make the page reload its state
    fixture.postMessage.mockClear();
    listener();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(replies("features")).toHaveLength(0);
  });
});

describe("Computer use settings messages with a host", () => {
  let host: FakeComputerHost;
  beforeEach(() => { host = new FakeComputerHost(); setComputerHost(host); });

  it("answers status, display and test requests from the host", async () => {
    const status = vi.spyOn(host, "status");
    await send({ type: "computerStatus" });
    expect(last("computerStatus").status).toMatchObject({ available: true, platform: "win32", elevated: false });
    // the settings page polls: it must never start the input driver or probe the shortcut
    expect(status).toHaveBeenCalledWith({ passive: true });
    await send({ type: "computerDisplays" });
    expect(last("computerDisplays").displays).toEqual([expect.objectContaining({ id: "1001", primary: true })]);
    await send({ type: "computerTest", requestId: "t1" });
    expect(last("computerTestResult")).toMatchObject({ requestId: "t1", result: { ok: true, input: { ok: true } } });
    expect(last("computerTestResult").error).toBeUndefined();
  });
  it("turns a failing test into an error message instead of throwing", async () => {
    host.test = async () => { throw new Error("capture exploded"); };
    await send({ type: "computerTest", requestId: "t2" });
    expect(last("computerTestResult")).toEqual({ type: "computerTestResult", requestId: "t2", error: "capture exploded" });
  });
  it("reports a throwing status as unavailable", async () => {
    host.status = async () => { throw new Error("driver died"); };
    await send({ type: "computerStatus" });
    expect(last("computerStatus").status).toEqual({ available: false, reason: "driver died" });
  });
  it("lists the newest audit entries within bounds and clears them", async () => {
    for (let i = 0; i < 700; i++) host.auditLog.push(entry(i));
    await send({ type: "computerAuditGet", limit: 5 });
    expect(last("computerAudit").entries.map((e: ComputerAuditEntry) => e.at)).toEqual([699, 698, 697, 696, 695]);
    await send({ type: "computerAuditGet", limit: 1e9 });
    expect(last("computerAudit").entries).toHaveLength(COMPUTER_LIMITS.auditEntries);
    await send({ type: "computerAuditGet" });
    expect(last("computerAudit").entries).toHaveLength(100);
    await send({ type: "computerAuditGet", limit: "all" });
    expect(last("computerAudit").entries).toHaveLength(100);
    await send({ type: "computerAuditClear" });
    expect(host.auditLog).toEqual([]);
    expect(last("computerAudit").entries).toEqual([]);
  });
  it("opens the folder chooser through the host and echoes the request id", async () => {
    await send({ type: "computerPickFolder", requestId: "pick-1" });
    expect(last("computerFolder")).toEqual({ type: "computerFolder", requestId: "pick-1", path: "C:/shots" });
    host.pickFolder = async () => { throw new Error("dialog failed"); };
    await send({ type: "computerPickFolder", requestId: "pick-2" });
    expect(last("computerFolder")).toMatchObject({ requestId: "pick-2" });
    expect(last("computerFolder").path).toBeUndefined();
    await send({ type: "computerPickFolder", requestId: "x".repeat(500) });
    expect(last("computerFolder").requestId).toHaveLength(64);
  });
  it("stops through the host and refreshes the status", async () => {
    const stop = vi.fn();
    host.onEmergencyStop(stop);
    await send({ type: "computerEmergencyStop" });
    expect(stop).toHaveBeenCalledWith("settings");
    expect(host.stopped).toBe(true);
    expect(last("computerStatus")).toBeDefined();
  });
  it("pushes a fresh status when the desktop registers or removes its host", async () => {
    fixture.postMessage.mockClear();
    setComputerHost(undefined);
    await vi.waitFor(() => expect(last("computerStatus")?.status).toMatchObject({ available: false }));
    setComputerHost(host);
    await vi.waitFor(() => expect(last("computerStatus")?.status).toMatchObject({ available: true }));
  });
  it("stops pushing after the panel is disposed", async () => {
    SettingsPanel.currentPanel?.dispose();
    fixture.postMessage.mockClear();
    setComputerHost(undefined);
    setComputerHost(host);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(replies("computerStatus")).toEqual([]);
  });
});
