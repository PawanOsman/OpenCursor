/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SidebarProvider } from "./sidebarProvider";
import { runAgent } from "../agent/loop";
import { DEFAULT_APPROVAL } from "../agent/approvalPolicy";
import * as vscode from "vscode";

const state = vi.hoisted(() => ({ root: "" }));

vi.mock("vscode", () => ({ env: { appName: "Visual Studio Code" }, workspace: { isTrusted: true }, window: { showWarningMessage: vi.fn(), showErrorMessage: vi.fn(), state: { focused: true } }, commands: { executeCommand: vi.fn() } }));
vi.mock("../agent/loop", () => ({ runAgent: vi.fn() }));
vi.mock("../agent/provider", () => ({ generateTitle: vi.fn(), listModels: vi.fn() }));
vi.mock("../stores/featureStore", () => ({ MODEL_CATALOG: [], optionsToParams: () => ({}), kindMatches: (a: string, b: string) => a === b, providerEnabled: (p: any) => p.enabled !== false }));
vi.mock("../agent/llamacpp", () => ({ ensureLoaded: vi.fn(), serverUrlFor: () => "http://local" }));
vi.mock("../agent/ollama", () => ({ ollamaOpenAIBase: () => "http://ollama" }));
vi.mock("../agent/oauth", () => ({ isConnected: vi.fn(() => true), OAUTH_LABEL: { codex: "Codex" } }));
vi.mock("../stores/usageStore", () => ({ recordUsage: vi.fn() }));
vi.mock("../integrations/hooksRunner", () => ({ runHooks: vi.fn(), runBlockingHooks: vi.fn(async () => undefined) }));
vi.mock("../context/workspaceUtils", () => ({ getWorkspaceRoot: () => state.root, findWorkspaceRoot: () => state.root, safePath: (p: string) => p, withWorkspaceRoot: (_root: string | undefined, work: () => unknown) => work(), toWorkspacePath: (p: string) => p, normalizePathInput: (p: string) => p }));
vi.mock("../agent/personas", async (importOriginal) => await importOriginal());
vi.mock("../stores/pendingChanges", () => ({ pendingChanges: { rejectAll: vi.fn(), rejectAllSettled: vi.fn(async () => ({ reverted: [], failed: [] })), discardScope: vi.fn(async () => 0), list: vi.fn(() => []), get: vi.fn(), has: vi.fn(() => false) } }));
vi.mock("./fileIcons", () => ({}));
vi.mock("../context/mentions", () => ({ resolveMentions: vi.fn(), invalidateMentionCaches: vi.fn() }));
vi.mock("../logging", () => ({ getLog: () => ({ appendLine: vi.fn() }), logError: vi.fn() }));

function memento() {
  const values = new Map<string, any>();
  return { values, get: (key: string, fallback?: any) => values.has(key) ? structuredClone(values.get(key)) : fallback, update: async (key: string, value: any) => { if (value === undefined) values.delete(key); else values.set(key, structuredClone(value)); } };
}

function fixture() {
  const context = { globalState: memento(), workspaceState: memento() };
  const settings: any = { model: "api::m", maxResponseLength: 0 };
  const features: any = { providers: [{ id: "api", kind: "anthropic", enabled: true, baseUrl: "https://api.example.test" }], llamacppModels: [], autoGenerateTitles: false, hooks: [], subagents: [], approvalPolicy: structuredClone(DEFAULT_APPROVAL), maxAgentSteps: 10, activeTeamIds: [], customPersonas: [], activePersonaId: "default" };
  const host = new SidebarProvider(context as any, { getSettings: () => settings, saveSettings: vi.fn(), getProviderKey: async () => "k" } as any, { get: () => features, set: vi.fn(), allModels: () => [], optionsFor: () => [] } as any) as any;
  host._view = { webview: { postMessage: vi.fn() } };
  host._sendConversations = vi.fn();
  host._personaPromptFor = () => "test prompt";
  host._contextTokensFor = () => 8000;
  host._modelsForProvider = () => [];
  host._resolveProviderForModel = vi.fn(async (model: string) => ({ baseUrl: "https://api.example.test", apiKey: "k", model, anthropic: false }));
  host._buildModelList = () => [{ id: "api::fast" }, { id: "api::m" }];
  return host;
}

async function send(host: any, text: string) {
  const before = vi.mocked(runAgent).mock.calls.length;
  await host._submitMessage({ convId: host._activeId ?? null, text });
  await vi.waitFor(() => expect(vi.mocked(runAgent).mock.calls.length).toBe(before + 1));
  await host._queueWorkers.get(host._activeId)?.catch(() => {});
  return vi.mocked(runAgent).mock.calls.at(-1)![0];
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(runAgent).mockResolvedValue(undefined);
  state.root = fs.mkdtempSync(path.join(os.tmpdir(), "slash-host-"));
  fs.mkdirSync(path.join(state.root, ".claude", "commands"), { recursive: true });
  fs.writeFileSync(path.join(state.root, ".claude", "commands", "fix.md"), "---\ndescription: Fix an issue\nmodel: fast\n---\nFix issue $1 and explain: $ARGUMENTS");
  (vscode.workspace as any).isTrusted = true;
});
afterEach(() => { fs.rmSync(state.root, { recursive: true, force: true }); });

describe("slash commands in the host", () => {
  it("sends the expanded command to the model but stores what the user typed", async () => {
    const host = fixture();
    const options = await send(host, "/fix 42 flaky test");
    expect(options.prompt).toBe("Fix issue 42 and explain: 42 flaky test");
    expect(options.model).toBe("api::fast");
    expect(options.forceCompact).toBeUndefined();
    const turn = host._store.get(host._activeId).turns.find((t: any) => t.role === "user");
    expect(turn.text).toBe("/fix 42 flaky test");
  });

  it("leaves unknown slash text and paths untouched", async () => {
    const host = fixture();
    expect((await send(host, "/unknown thing")).prompt).toBe("/unknown thing");
    expect((await send(host, "/usr/bin/env is what?")).prompt).toBe("/usr/bin/env is what?");
  });

  it("does not load workspace commands in an untrusted workspace", async () => {
    (vscode.workspace as any).isTrusted = false;
    const host = fixture();
    expect((await send(host, "/fix 1")).prompt).toBe("/fix 1");
    expect((await host._slashCommands()).filter((c: any) => c.source === "workspace")).toEqual([]);
  });

  it("turns /compact into a forced compaction with its instructions", async () => {
    const host = fixture();
    const options = await send(host, "/compact keep the API decisions");
    expect(options.forceCompact).toEqual({ instructions: "keep the API decisions" });
    expect((await send(host, "/compact")).forceCompact).toEqual({ instructions: undefined });
  });
});
