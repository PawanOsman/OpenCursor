/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarProvider } from "./sidebarProvider";
import { ConversationStore } from "../stores/conversationStore";
import { runAgent } from "../agent/loop";
import { generateTitle } from "../agent/provider";
import * as oauth from "../agent/oauth";
import { PROVIDER_PRESETS } from "../shared/providerCatalog";
import { DEFAULT_APPROVAL, type ApprovalPolicy } from "../agent/approvalPolicy";
import { MODEL_CATALOG, type ModelDef } from "../stores/featureStore";
import * as vscode from "vscode";
import { pendingChanges } from "../stores/pendingChanges";

vi.mock("vscode", () => ({ env: { appName: "Visual Studio Code" }, window: { showWarningMessage: vi.fn(), showErrorMessage: vi.fn(), state: { focused: true } }, commands: { executeCommand: vi.fn() } }));
vi.mock("../agent/loop", () => ({ runAgent: vi.fn() }));
vi.mock("../agent/provider", () => ({ generateTitle: vi.fn(), listModels: vi.fn() }));
vi.mock("../stores/featureStore", () => ({ MODEL_CATALOG: [], optionsToParams: () => ({}), kindMatches: (a: string, b: string) => a === b, providerEnabled: (p: any) => p.enabled !== false }));
vi.mock("../agent/llamacpp", () => ({ ensureLoaded: vi.fn(), serverUrlFor: () => "http://local" }));
vi.mock("../agent/ollama", () => ({ ollamaOpenAIBase: () => "http://ollama" }));
vi.mock("../agent/oauth", () => ({ isConnected: vi.fn(() => true), OAUTH_LABEL: { codex: "Codex" } }));
vi.mock("../stores/usageStore", () => ({ recordUsage: vi.fn() }));
vi.mock("../integrations/hooksRunner", () => ({ runHooks: vi.fn(), runBlockingHooks: vi.fn(async () => undefined) }));
const state = vi.hoisted(() => ({ root: undefined as string | undefined, fallback: true }));
vi.mock("../context/workspaceUtils", () => ({ getWorkspaceRoot: () => state.root ?? "/neutral", findWorkspaceRoot: () => state.root, hasFallbackWorkspaceRoot: () => state.fallback, safePath: (p: string) => p, withWorkspaceRoot: (_root: string | undefined, work: () => unknown) => work() }));
vi.mock("../agent/personas", async (importOriginal) => await importOriginal());
vi.mock("../stores/pendingChanges", () => ({ pendingChanges: { rejectAll: vi.fn(), rejectAllSettled: vi.fn(async () => ({ reverted: [], failed: [] })), discardScope: vi.fn(async () => 0), list: vi.fn(() => []), get: vi.fn(), has: vi.fn(() => false) } }));
vi.mock("./fileIcons", () => ({}));
vi.mock("../context/mentions", () => ({ resolveMentions: vi.fn(), invalidateMentionCaches: vi.fn() }));
vi.mock("../logging", () => ({ getLog: () => ({ appendLine: vi.fn() }), logError: vi.fn() }));

function memento() {
  const values = new Map<string, any>();
  return {
    get: (key: string, fallback?: any) => values.has(key) ? structuredClone(values.get(key)) : fallback,
    update: async (key: string, value: any) => {
      if (value === undefined) values.delete(key);
      else values.set(key, structuredClone(value));
    },
  };
}
async function fixture(approvalPolicy: ApprovalPolicy = structuredClone(DEFAULT_APPROVAL)) {
  const context = { globalState: memento(), workspaceState: memento() };
  const store = new ConversationStore(context as any);
  const a = await store.create(), b = await store.create();
  const features = { providers: [{ id: "api", kind: "anthropic", enabled: true, baseUrl: "https://api.example.test" }], llamacppModels: [], autoGenerateTitles: false, hooks: [], subagents: [], approvalPolicy, maxAgentSteps: 10 };
  const host = new SidebarProvider(context as any, { getSettings: () => ({ model: "api::model", maxResponseLength: 0 }), getProviderKey: async () => "test-key" } as any, { get: () => features, allModels: () => [], optionsFor: () => [] } as any) as any;
  host._activeId = b.id;
  host._view = { webview: { postMessage: vi.fn() } };
  host._sendConversations = vi.fn();
  host._personaPromptFor = () => "test prompt";
  host._contextTokensFor = () => 8000;
  host._modelsForProvider = () => [];
  host.featureStore.optionsFor = () => [];
  return { host, store, a, b, features };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(oauth.isConnected).mockReturnValue(true);
  MODEL_CATALOG.length = 0;
  state.root = undefined;
  state.fallback = true;
  void generateTitle;
});

async function run(root: string | undefined) {
  state.root = root;
  const { host, a } = await fixture();
  host._resolveProviderForModel = vi.fn(async () => ({ baseUrl: "https://api.example.test", apiKey: "test", model: "test", anthropic: false }));
  vi.mocked(runAgent).mockResolvedValueOnce(undefined);
  await host._handleMessage("What is a monad?", undefined, { convId: a.id });
  return vi.mocked(runAgent).mock.calls[0][0];
}

describe("agent run options without a folder", () => {
  it("withholds no file, search or terminal tool for a missing folder but still says there is no folder", async () => {
    const options = await run(undefined);
    for (const tool of ["Read", "Write", "StrReplace", "Glob", "Grep", "ListDir", "SemanticSearch", "Shell", "AwaitShell", "WriteStdin", "RunChecks"]) expect(options.unavailableTools).not.toContain(tool);
    for (const tool of ["WebSearch", "WebFetch", "AskQuestion", "TodoWrite", "CallMcpTool"]) expect(options.unavailableTools).not.toContain(tool);
    expect(options.extraInstructions).toContain("No working folder is open");
    expect(options.workspaceRoot).toBeUndefined();
  });

  it("keeps every tool in a host that registered no neutral fallback directory (VS Code)", async () => {
    state.fallback = false;
    const options = await run(undefined);
    expect(options.unavailableTools).not.toContain("Read");
    expect(options.unavailableTools).not.toContain("Shell");
    expect(options.extraInstructions).not.toContain("No working folder is open");
  });

  it("keeps every tool and the regular instructions when a folder is open", async () => {
    const options = await run("/project");
    expect(options.unavailableTools).not.toContain("Read");
    expect(options.unavailableTools).not.toContain("Shell");
    expect(options.extraInstructions).not.toContain("No working folder is open");
    expect(options.workspaceRoot).toBe("/project");
  });
});
