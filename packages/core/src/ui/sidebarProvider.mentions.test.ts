/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Host side of @skill / @plugin / @mcp: menu search routing, pill clicks, the disabled-server preflight and the
// options handed to resolveMentions at send time.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarProvider } from "./sidebarProvider";
import { ConversationStore } from "../stores/conversationStore";
import { runAgent } from "../agent/loop";
import * as oauth from "../agent/oauth";
import { DEFAULT_APPROVAL } from "../agent/approvalPolicy";
import { MODEL_CATALOG } from "../stores/featureStore";
import * as vscode from "vscode";
import { mcpManager } from "../integrations/mcpClient";
import * as mentions from "../context/mentions";

vi.mock("vscode", () => ({
  env: { appName: "Visual Studio Code" },
  window: { showWarningMessage: vi.fn(), showErrorMessage: vi.fn(), showTextDocument: vi.fn(async () => ({})), state: { focused: true } },
  workspace: { openTextDocument: vi.fn(async (uri: unknown) => ({ uri })) },
  Uri: { file: (fsPath: string) => ({ fsPath }) },
  commands: { executeCommand: vi.fn() },
}));
vi.mock("../agent/loop", () => ({ runAgent: vi.fn() }));
vi.mock("../agent/provider", () => ({ generateTitle: vi.fn(), listModels: vi.fn() }));
vi.mock("../stores/featureStore", () => ({ MODEL_CATALOG: [], optionsToParams: () => ({}), kindMatches: (a: string, b: string) => a === b, providerEnabled: (p: any) => p.enabled !== false }));
vi.mock("../agent/llamacpp", () => ({ ensureLoaded: vi.fn(), serverUrlFor: () => "http://local" }));
vi.mock("../agent/ollama", () => ({ ollamaOpenAIBase: () => "http://ollama" }));
vi.mock("../agent/oauth", () => ({ isConnected: vi.fn(() => true), OAUTH_LABEL: { codex: "Codex" } }));
vi.mock("../stores/usageStore", () => ({ recordUsage: vi.fn() }));
vi.mock("../integrations/hooksRunner", () => ({ runHooks: vi.fn(), runBlockingHooks: vi.fn(async () => undefined) }));
vi.mock("../context/workspaceUtils", () => ({ getWorkspaceRoot: () => "/project", findWorkspaceRoot: () => "/project", hasFallbackWorkspaceRoot: () => false, safePath: (p: string) => p, withWorkspaceRoot: (_root: string | undefined, work: () => unknown) => work() }));
vi.mock("../agent/personas", async (importOriginal) => await importOriginal());
vi.mock("../stores/pendingChanges", () => ({ pendingChanges: { rejectAll: vi.fn(), rejectAllSettled: vi.fn(async () => ({ reverted: [], failed: [] })), discardScope: vi.fn(async () => 0), list: vi.fn(() => []), get: vi.fn(), has: vi.fn(() => false) } }));
vi.mock("./fileIcons", () => ({}));
vi.mock("../context/mentions", () => ({
  resolveMentions: vi.fn(async () => "<attached_skill name=\"pdf\" />"),
  searchFilesAndFolders: vi.fn(), searchCommits: vi.fn(), searchDocSources: vi.fn(), searchTerminals: vi.fn(), searchRules: vi.fn(), searchCode: vi.fn(), branchDiffItem: vi.fn(),
  searchSkills: vi.fn(async () => [{ kind: "skill", name: "pdf", path: "pdf" }]),
  searchPlugins: vi.fn(async () => [{ kind: "plugin", name: "Acme", path: "acme" }]),
  searchMcpServers: vi.fn(async () => [{ kind: "mcp", name: "github", path: "github" }]),
  searchQuick: vi.fn(async () => [{ kind: "skill", name: "pdf", path: "pdf" }]),
  disabledMcpMentions: vi.fn(async () => ["off"]), invalidateMentionCaches: vi.fn(),
  findSkillFile: vi.fn(async (name: string) => (name === "pdf" ? "/skills/pdf/SKILL.md" : undefined)),
}));
vi.mock("../logging", () => ({ getLog: () => ({ appendLine: vi.fn() }), logError: vi.fn() }));

function memento() {
  const values = new Map<string, any>();
  return {
    get: (key: string, fallback?: any) => values.has(key) ? structuredClone(values.get(key)) : fallback,
    update: async (key: string, value: any) => { if (value === undefined) values.delete(key); else values.set(key, structuredClone(value)); },
  };
}

const userServer = { name: "off", transport: "stdio", command: "node", enabled: false };
async function fixture(mcpServers: any[] = [userServer]) {
  const context = { globalState: memento(), workspaceState: memento() };
  const store = new ConversationStore(context as any);
  const a = await store.create();
  const features: any = { providers: [{ id: "api", kind: "anthropic", enabled: true, baseUrl: "https://api.example.test" }], llamacppModels: [], autoGenerateTitles: false, hooks: [], subagents: [], approvalPolicy: structuredClone(DEFAULT_APPROVAL), maxAgentSteps: 10, mcpServers };
  const featureStore = { get: () => features, set: vi.fn(async (patch: any) => { Object.assign(features, patch); return features; }), allModels: () => [], optionsFor: () => [] };
  const host = new SidebarProvider(context as any, { getSettings: () => ({ model: "api::model", maxResponseLength: 0 }), getProviderKey: async () => "test-key" } as any, featureStore as any) as any;
  host._activeId = a.id;
  host._view = { webview: { postMessage: vi.fn() } };
  host._sendConversations = vi.fn();
  host._personaPromptFor = () => "test prompt";
  host._contextTokensFor = () => 8000;
  host._modelsForProvider = () => [];
  return { host, features, featureStore, a };
}
const posted = (host: any) => host._view.webview.postMessage.mock.calls.map((call: any[]) => call[0]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(oauth.isConnected).mockReturnValue(true);
  MODEL_CATALOG.length = 0;
});

describe("mention menu search", () => {
  it("routes skills, plugins, MCP servers and the grouped quick query to their providers, with this computer's MCP config", async () => {
    const { host, features } = await fixture();
    for (const kind of ["skills", "plugins", "mcp", "quick"]) await host._searchMentions(kind, "pd", 7);
    const env = { mcpConfigs: features.mcpServers, remote: false };
    expect(mentions.searchSkills).toHaveBeenCalledWith("pd", env);
    expect(mentions.searchPlugins).toHaveBeenCalledWith("pd", env);
    expect(mentions.searchMcpServers).toHaveBeenCalledWith("pd", env);
    expect(mentions.searchQuick).toHaveBeenCalledWith("pd", env);
    expect(posted(host).map((m: any) => [m.type, m.kind, m.requestId])).toEqual([
      ["mentionSearchResults", "skills", 7], ["mentionSearchResults", "plugins", 7], ["mentionSearchResults", "mcp", 7], ["mentionSearchResults", "quick", 7],
    ]);
    expect(posted(host)[0].items[0]).toMatchObject({ kind: "skill", path: "pdf" });
  });

  it("answers with no items when a provider throws", async () => {
    const { host } = await fixture();
    vi.mocked(mentions.searchSkills).mockRejectedValueOnce(new Error("disk"));
    await host._searchMentions("skills", "", 1);
    expect(posted(host)).toEqual([{ type: "mentionSearchResults", requestId: 1, kind: "skills", items: [] }]);
  });
});

describe("clicking a pill", () => {
  it("opens the SKILL.md found by NAME, never a path from the tag", async () => {
    const { host } = await fixture();
    host._openFile = vi.fn();
    await host._openMention("skill", "pdf");
    expect(mentions.findSkillFile).toHaveBeenCalledWith("pdf", expect.any(Object));
    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith({ fsPath: "/skills/pdf/SKILL.md" });
    expect(vscode.window.showTextDocument).toHaveBeenCalled();
    await host._openMention("skill", "C:\\secret\\SKILL.md");
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining("not available"));
    expect(host._openFile).not.toHaveBeenCalled();
  });

  it("opens the Tools & MCPs settings for plugin and MCP pills and never treats the key as a file", async () => {
    const { host } = await fixture();
    host._openFile = vi.fn();
    await host._openMention("plugin", "acme");
    await host._openMention("mcp", "github");
    expect(vscode.commands.executeCommand).toHaveBeenNthCalledWith(1, "ocursor.openSettings", "mcp");
    expect(vscode.commands.executeCommand).toHaveBeenNthCalledWith(2, "ocursor.openSettings", "mcp");
    expect(host._openFile).not.toHaveBeenCalled();
  });
});

describe("disabled MCP server preflight (interactive sends only)", () => {
  it("reports which mentioned servers are disabled", async () => {
    const { host } = await fixture();
    await host._checkMentions("req-1", 'Use <attached type="mcp" title="off" content="off" />');
    expect(mentions.disabledMcpMentions).toHaveBeenCalledWith([{ kind: "mcp", name: "off", path: "off" }], expect.any(Object));
    expect(posted(host)).toEqual([{ type: "mentionCheckResult", requestId: "req-1", disabled: ["off"] }]);
  });

  it("enables only the named user server, persists it, reconnects and waits for it", async () => {
    const plugin = { name: "plugin-acme-api", transport: "stdio", command: "node", enabled: false };
    const project = { name: "proj", transport: "stdio", command: "node", enabled: false, scope: "project" };
    const { host, features, featureStore } = await fixture([userServer, plugin, project, { name: "other", transport: "stdio", command: "node", enabled: false }]);
    const sync = vi.spyOn(mcpManager, "sync").mockResolvedValue(undefined);
    const settled = vi.spyOn(mcpManager, "whenSettled").mockResolvedValue(undefined);
    await host._checkMentions("req-1", 'Use <attached type="mcp" title="off" content="off" />');
    await host._enableMcpServers("req-2", ["off", "plugin-acme-api", "proj", "missing"]);
    expect(featureStore.set).toHaveBeenCalledTimes(1);
    expect(features.mcpServers.map((s: any) => [s.name, s.enabled])).toEqual([["off", true], ["plugin-acme-api", false], ["proj", false], ["other", false]]);
    expect(sync).toHaveBeenCalledWith(features.mcpServers);
    expect(settled).toHaveBeenCalledWith(15_000);
    expect(posted(host).slice(-1)).toEqual([{ type: "mcpServersEnabled", requestId: "req-2", enabled: ["off"] }]);
  });

  it("refuses to enable a server the preflight never offered", async () => {
    const { host, featureStore } = await fixture([userServer]);
    const sync = vi.spyOn(mcpManager, "sync").mockResolvedValue(undefined);
    await host._enableMcpServers("req-x", ["off"]);
    expect(featureStore.set).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
    expect(posted(host)).toEqual([{ type: "mcpServersEnabled", requestId: "req-x", enabled: [] }]);
  });

  it("changes nothing when asked to enable something that is not a disabled user server", async () => {
    const { host, featureStore } = await fixture([{ name: "on", transport: "stdio", command: "node", enabled: true }]);
    const sync = vi.spyOn(mcpManager, "sync").mockResolvedValue(undefined);
    await host._enableMcpServers("req-3", ["on", "ghost"]);
    expect(featureStore.set).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
    expect(posted(host)).toEqual([{ type: "mcpServersEnabled", requestId: "req-3", enabled: [] }]);
  });
});

describe("send-time expansion", () => {
  async function send(model: { oauthKind?: string }, text = 'Use <attached type="skill" title="pdf" content="pdf" />') {
    const { host, a } = await fixture();
    host._resolveProviderForModel = vi.fn(async () => ({ baseUrl: "https://api.example.test", apiKey: "test", model: "test", anthropic: false, ...model }));
    vi.mocked(runAgent).mockResolvedValueOnce(undefined);
    await host._handleMessage(text, undefined, { convId: a.id });
    return { options: vi.mocked(runAgent).mock.calls[0][0], host };
  }

  it("resolves the message's mentions and appends the blocks after the text", async () => {
    const { options } = await send({});
    expect(mentions.resolveMentions).toHaveBeenCalledTimes(1);
    const [parsed, , , , resolveOptions] = vi.mocked(mentions.resolveMentions).mock.calls[0] as any[];
    expect(parsed).toEqual([{ kind: "skill", name: "pdf", path: "pdf" }]);
    expect(resolveOptions).toMatchObject({ remote: false, chatOnly: false });
    expect(options.prompt).toBe('Use <attached type="skill" title="pdf" content="pdf" />\n\n<attached_skill name="pdf" />');
  });

  it("tells the expansion when the provider is chat-only (no MCP tools)", async () => {
    await send({ oauthKind: "trae" });
    expect((vi.mocked(mentions.resolveMentions).mock.calls[0] as any[])[4]).toMatchObject({ chatOnly: true });
  });

  it("does not prompt or ask the webview anything on the send path (queued sends included)", async () => {
    const { host } = await send({}, 'Use <attached type="mcp" title="off" content="off" />');
    expect(posted(host).some((m: any) => m.type === "mentionCheckResult" || m.type === "mcpServersEnabled")).toBe(false);
    expect(mentions.disabledMcpMentions).not.toHaveBeenCalled();
  });
});
