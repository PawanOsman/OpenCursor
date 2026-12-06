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
  confirm: vi.fn(async (..._args: unknown[]): Promise<string | undefined> => undefined),
  hooks: [] as Array<{ command: string }>,
  saveHook: vi.fn(),
}));

vi.mock("vscode", () => ({
  ViewColumn: { One: 1 },
  Uri: { joinPath: () => "icon" },
  env: {},
  window: { showWarningMessage: fixture.confirm, showErrorMessage: vi.fn(), createWebviewPanel: () => ({
    webview: { html: "", postMessage: fixture.postMessage, onDidReceiveMessage: (callback: typeof fixture.receive) => { fixture.receive = callback; return { dispose() {} }; } },
    onDidDispose: () => ({ dispose() {} }), dispose() {}, reveal() {},
  }) },
}));
vi.mock("../agent/oauth", () => ({ getStatus: () => ({ accounts: [], errors: {}, balanceStrategy: "first" }), onOAuthStatus: () => ({ dispose() {} }) }));
vi.mock("../stores/settingsManager", () => ({ DEFAULT_SETTINGS: {} }));
vi.mock("../agent/provider", () => ({ listModels: vi.fn() }));
vi.mock("./webviewHtml", () => ({ renderWebviewHtml: () => "<html></html>", webviewResourceRoots: () => [] }));
vi.mock("../stores/featureStore", () => ({ MODEL_CATALOG: [], PROVIDER_PRESETS: {}, getProviderApiKeys: (provider: any) => provider.apiKeys ?? [{ id: provider.id, label: "Key 1", enabled: true }] }));
vi.mock("../context/workspaceContext", () => ({ listRules: vi.fn(), listSkills: vi.fn() }));
vi.mock("../integrations/mcpClient", () => ({ mcpManager: { status: () => [], sync: vi.fn(async () => {}), savedConfigs: () => [] } }));
vi.mock("../agent/personas", () => ({ BUILTIN_PERSONAS: [] }));
vi.mock("../agent/semanticIndex", () => ({ onIndexStatus: () => () => {} }));
vi.mock("../agent/docsIndex", () => ({ onDocsStatus: () => () => {} }));
vi.mock("../context/workspaceUtils", () => ({ getWorkspaceRoot: vi.fn(), findWorkspaceRoot: vi.fn(), hasWorkspaceFolder: () => false }));
vi.mock("../agent/llamacpp", () => ({ onLlamacppStatus: () => ({ dispose() {} }) }));
vi.mock("../agent/ollama", () => ({ onOllamaStatus: () => ({ dispose() {} }) }));
vi.mock("../stores/usageStore", () => ({ getUsage: () => ({}), onUsageChanged: () => () => {} }));
vi.mock("../integrations/externalHooks", () => ({ listExternalHooks: () => fixture.hooks, saveExternalHook: fixture.saveHook, deleteExternalHook: vi.fn() }));
vi.mock("../stores/modelRegistry", () => ({ onAllModels: () => () => {}, getAllModels: () => null, refreshAllModels: async () => undefined, updateSourceModels: () => undefined, scopeModelId: (id: string) => id }));

import { SettingsPanel } from "./settingsPanel";


import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

let dir: string;
beforeEach(() => { vi.clearAllMocks(); dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-version-")); });
afterEach(() => { SettingsPanel.currentPanel?.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });

const open = (context: Record<string, unknown>) => SettingsPanel.createOrShow({ extensionUri: "extension", ...context } as any, { getProviderKey: async () => undefined, setProviderKey: async () => undefined, getSettings: () => ({}), getApiKey: async () => "" } as any,
  { get: () => ({ providers: [], mcpServers: [], hooks: [] }), set: vi.fn(), notifyChanged: () => undefined, getSettings: () => ({}), getApiKey: async () => "" } as any);
const loaded = () => fixture.postMessage.mock.calls.map(([m]) => m as Record<string, unknown>).find((m) => m.type === "loadSettings");

describe("About page version", () => {
  it("sends the version from the extension's own package.json", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "x", version: "9.8.7" }));
    open({ extensionPath: dir });
    await fixture.receive!({ type: "getSettings" });
    expect(loaded()?.version).toBe("9.8.7");
  });

  it("prefers the version the host reports for the extension", async () => {
    open({ extension: { packageJSON: { version: "1.2.3" } }, extensionPath: dir });
    await fixture.receive!({ type: "getSettings" });
    expect(loaded()?.version).toBe("1.2.3");
  });

  it("sends no version when none can be read", async () => {
    open({ extensionPath: dir });
    await fixture.receive!({ type: "getSettings" });
    expect(loaded()?.version).toBeUndefined();
  });
});
