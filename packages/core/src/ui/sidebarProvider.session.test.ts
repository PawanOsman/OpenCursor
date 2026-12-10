/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarProvider } from "./sidebarProvider";
import { ConversationStore } from "../stores/conversationStore";
import { runAgent } from "../agent/loop";
import { DEFAULT_APPROVAL } from "../agent/approvalPolicy";
import { MODEL_CATALOG } from "../stores/featureStore";
import { setComputerHost } from "../agent/computer/registry";
import { resetComputerRuns } from "../agent/computer/runState";
import { FakeComputerHost } from "../agent/computer/fakeHost";
import { DEFAULT_COMPUTER_USE, type ComputerUseConfig } from "../agent/computer/types";
import { normalizeComputerCustom as normalizeCustom } from "../agent/computer/custom";
import * as vscode from "vscode";

vi.mock("vscode", () => ({ env: { appName: "Visual Studio Code" }, window: { showWarningMessage: vi.fn(), showErrorMessage: vi.fn(), state: { focused: true } }, commands: { executeCommand: vi.fn() } }));
vi.mock("../agent/loop", () => ({ runAgent: vi.fn() }));
vi.mock("../agent/provider", () => ({ generateTitle: vi.fn(), listModels: vi.fn() }));
vi.mock("../stores/featureStore", () => ({ MODEL_CATALOG: [], optionsToParams: () => ({}), kindMatches: (a: string, b: string) => a === b, providerEnabled: (p: any) => p.enabled !== false }));
vi.mock("../agent/llamacpp", () => ({ ensureLoaded: vi.fn(), serverUrlFor: () => "http://local" }));
vi.mock("../agent/ollama", () => ({ ollamaOpenAIBase: () => "http://ollama" }));
vi.mock("../agent/oauth", () => ({ isConnected: vi.fn(() => true), OAUTH_LABEL: { codex: "Codex" } }));
vi.mock("../stores/usageStore", () => ({ recordUsage: vi.fn() }));
vi.mock("../integrations/hooksRunner", () => ({ runHooks: vi.fn(), runBlockingHooks: vi.fn(async () => undefined) }));
vi.mock("../context/workspaceUtils", () => ({ getWorkspaceRoot: () => "/workspace", findWorkspaceRoot: () => "/workspace", safePath: (p: string) => p, withWorkspaceRoot: (_root: string | undefined, work: () => unknown) => work(), toWorkspacePath: (p: string) => p, normalizePathInput: (p: string) => p }));
vi.mock("../agent/personas", async (importOriginal) => await importOriginal());
vi.mock("../stores/pendingChanges", () => ({ pendingChanges: { rejectAll: vi.fn(), rejectAllSettled: vi.fn(async () => ({ reverted: [], failed: [] })), discardScope: vi.fn(async () => 0), list: vi.fn(() => []), get: vi.fn(), has: vi.fn(() => false) } }));
vi.mock("./fileIcons", () => ({}));
vi.mock("../context/mentions", () => ({ resolveMentions: vi.fn(), invalidateMentionCaches: vi.fn() }));
vi.mock("../logging", () => ({ getLog: () => ({ appendLine: vi.fn() }), logError: vi.fn() }));

function memento() {
  const values = new Map<string, any>();
  return {
    values,
    get: (key: string, fallback?: any) => values.has(key) ? structuredClone(values.get(key)) : fallback,
    update: async (key: string, value: any) => { if (value === undefined) values.delete(key); else values.set(key, structuredClone(value)); },
  };
}

async function fixture(computerUse: Partial<ComputerUseConfig> = {}, existing?: { context: any; features?: any; settings?: any }) {
  const context = existing?.context ?? { globalState: memento(), workspaceState: memento() };
  const settings = existing?.settings ?? { model: "api::global-model", maxResponseLength: 0 };
  const features: any = existing?.features ?? {
    providers: [{ id: "api", kind: "anthropic", enabled: true, baseUrl: "https://api.example.test" }], llamacppModels: [], autoGenerateTitles: false, hooks: [], subagents: [],
    approvalPolicy: structuredClone(DEFAULT_APPROVAL), maxAgentSteps: 10, activeTeamIds: ["team-global"], customPersonas: [{ id: "reviewer", name: "Reviewer", description: "Reviews", prompt: "You are the REVIEWER persona." }], activePersonaId: "default", computerUse: { ...DEFAULT_COMPUTER_USE, enabled: true, ...computerUse },
  };
  const set = vi.fn(async (patch: any) => { Object.assign(features, patch); });
  const saveSettings = vi.fn(async (patch: any) => { Object.assign(settings, patch); });
  const host = new SidebarProvider(context as any, { getSettings: () => settings, saveSettings, getProviderKey: async () => "k" } as any, { get: () => features, set, allModels: () => [], optionsFor: () => [] } as any) as any;
  host._view = { webview: { postMessage: vi.fn() } };
  host._sendConversations = vi.fn();
  host._personaPromptFor = () => "test prompt";
  host._contextTokensFor = () => 8000;
  host._modelsForProvider = () => [];
  host._resolveProviderForModel = vi.fn(async (model: string) => ({ baseUrl: "https://api.example.test", apiKey: "k", model, anthropic: false }));
  host._buildModelList = () => [];
  return { host, context, features, set, settings, saveSettings };
}
/** What the Settings pages hold for the defaults of new chats (the unsent composer shows exactly this). */
const settingsSnapshot = (features: any, settings: any) => JSON.stringify({ model: settings.model, newChat: features.newChat, policy: features.approvalPolicy, cu: features.computerUse, teams: features.activeTeamIds, persona: features.activePersonaId, options: features.modelOptions });
const posts = (host: any, type: string) => host._view.webview.postMessage.mock.calls.map(([m]: any) => m).filter((m: any) => m.type === type);
const lastState = (host: any) => posts(host, "sessionState").at(-1);
const desktop = () => Object.assign(vscode.env, { desktop: true });
let fake: FakeComputerHost;

beforeEach(() => {
  vi.clearAllMocks();
  MODEL_CATALOG.length = 0;
  fake = new FakeComputerHost();
  setComputerHost(fake);
  vi.mocked(runAgent).mockResolvedValue(undefined);
});
afterEach(() => { setComputerHost(undefined); resetComputerRuns(); Object.assign(vscode.env, { desktop: false }); });

/** Send a first message in the (unsent) active chat and wait for the run to start. */
async function sendFirst(host: any, text: string, extra: { model?: string; mode?: string } = {}) {
  const before = vi.mocked(runAgent).mock.calls.length;
  await host._submitMessage({ convId: host._activeId ?? null, text, ...extra });
  await vi.waitFor(() => expect(vi.mocked(runAgent).mock.calls.length).toBe(before + 1));
  await host._queueWorkers.get(host._activeId)?.catch(() => {});
  return host._activeId as string;
}

describe("new-session defaults", () => {
  it("an edit in an unsent session becomes the default and the next new session starts from it", async () => {
    desktop();
    const { host, settings, saveSettings, features, context } = await fixture({ enabled: true });
    await host._newConversation();
    await host._applySessionSetting(null, { model: "api::m2", mode: "plan", agentApproval: "review", computerEnabled: true, computerApproval: "new-apps", teamIds: ["t1"] });
    // The defaults ARE the Settings values: the composer edit wrote them there and nothing hidden is kept.
    expect(features.newChat).toMatchObject({ mode: "plan", computerEnabled: true });
    expect(features.approvalPolicy.shell.mode).toBe("review");
    expect(features.approvalPolicy.computer.mode).not.toBe("review");
    expect(features.computerUse.approval).toBe("new-apps");
    expect(features.activeTeamIds).toEqual(["t1"]);
    expect(context.globalState.values.has("ocursor.sessionDefaults.v1")).toBe(false);
    expect(saveSettings).toHaveBeenCalledWith({ model: "api::m2" });
    expect(settings.model).toBe("api::m2");
    expect(lastState(host)).toMatchObject({ convId: undefined, state: { started: false, fromDefaults: true, model: "api::m2", mode: "plan", agentApproval: "review", teamIds: ["t1"], computer: { enabled: true, approval: "new-apps", effective: false, modeBlocked: true } } });
    // A second blank chat shows exactly the same values.
    host._view.webview.postMessage.mockClear();
    await host._newConversation();
    expect(lastState(host).state).toMatchObject({ model: "api::m2", mode: "plan", agentApproval: "review", computer: { enabled: true, approval: "new-apps" } });
    expect(host._approvalPolicy(null).shell.mode).toBe("review");
    expect(host._approvalPolicy(null).computer.mode).toBe("allow");
  });

  it("nothing is stored until the user edits: a new session is seeded from the global settings", async () => {
    desktop();
    const on = await fixture({ enabled: true, approval: "auto" });
    await on.host._newConversation();
    expect(lastState(on.host).state).toMatchObject({ model: "api::global-model", mode: "agent", teamIds: ["team-global"], computer: { enabled: true, approval: "auto", effective: true } });
    expect(on.context.globalState.values.has("ocursor.sessionDefaults.v1")).toBe(false);
    const off = await fixture({ enabled: false });
    await off.host._newConversation();
    expect(lastState(off.host).state.computer).toMatchObject({ enabled: false, masterEnabled: false, effective: false });
  });

  it("the first message freezes the session; later default changes and edits in the session never cross over", async () => {
    desktop();
    const { host, features, settings } = await fixture({ enabled: true });
    await host._newConversation();
    await host._applySessionSetting(null, { model: "api::first", agentApproval: "ask", computerEnabled: true });
    const id = await sendFirst(host, "hello", { model: "api::first", mode: "agent" });
    const stored = host._store.get(id).composer;
    expect(stored).toMatchObject({ model: "api::first", mode: "agent", agentApproval: "ask", teamIds: ["team-global"], computer: { enabled: true, approval: "ask" } });
    expect(stored.startedAt).toBeGreaterThan(0);
    const defaultsBefore = settingsSnapshot(features, settings);
    // An edit inside the started session stays in that session...
    await host._applySessionSetting(id, { model: "api::second", computerEnabled: false, agentApproval: "allow" });
    expect(host._store.get(id).composer).toMatchObject({ model: "api::second", agentApproval: "allow", computer: { enabled: false } });
    expect(settingsSnapshot(features, settings)).toBe(defaultsBefore);
    // ...and a change of the defaults (made in the next unsent chat) never reaches it.
    await host._newConversation();
    await host._applySessionSetting(null, { model: "api::third", computerEnabled: true, computerApproval: "auto" });
    expect(host._store.get(id).composer).toMatchObject({ model: "api::second", computer: { enabled: false } });
    expect(host._resolve(id).computer).toEqual({ enabled: false, approval: "ask" });
  });

  it("Ultracode of an unsent session never becomes a default; the first message carries it into the session", async () => {
    desktop();
    const { host, features, settings } = await fixture({ enabled: true });
    await host._newConversation();
    const defaultsBefore = settingsSnapshot(features, settings);
    await host._applySessionSetting(null, { ultracodeEnabled: true });
    expect(lastState(host).state.ultracode).toBe(true);
    expect(settingsSnapshot(features, settings)).toBe(defaultsBefore);
    const id = await sendFirst(host, "hello", { model: "api::first", mode: "agent" });
    expect(host._store.get(id).composer.ultracode).toBe(true);
    expect(host._resolve(id).ultracode).toBe(true);
    expect(host._transient?.ultracode).toBeUndefined();
    // The next new chat starts with the switch off.
    await host._newConversation();
    expect(lastState(host).state.ultracode).toBe(false);
    // A started session edits its own record.
    await host._applySessionSetting(id, { ultracodeEnabled: false });
    expect(host._store.get(id).composer.ultracode).toBeUndefined();
    expect(host._resolve(id).ultracode).toBe(false);
  });

  it("tells the composer the session started as soon as the first message froze it", async () => {
    desktop();
    const { host } = await fixture({ enabled: true });
    await host._newConversation();
    const id = await sendFirst(host, "hello", { model: "api::first", mode: "agent" });
    const state = lastState(host);
    expect(state.convId).toBe(id);
    expect(state.state).toMatchObject({ started: true, fromDefaults: false, model: "api::first" });
  });

  it("keeps a fetched but not yet enabled model for a session instead of reverting it", async () => {
    const { host } = await fixture({ enabled: true });
    host._fetchedCache = [{ providerId: "api", ids: ["raw-model"] }];
    host._buildModelList = () => [];
    expect(host._modelValid("raw-model")).toBe(true);
    expect(host._modelValid("gone-model")).toBe(false);
  });

  it("opening another session posts its own state; the new session keeps the defaults", async () => {
    desktop();
    const { host } = await fixture({ enabled: true });
    await host._newConversation();
    const one = await sendFirst(host, "one", { model: "api::a", mode: "agent" });
    await host._newConversation();
    await host._applySessionSetting(null, { model: "api::b", mode: "ask", computerEnabled: true, computerApproval: "auto" });
    const two = await sendFirst(host, "two", { model: "api::b", mode: "ask" });
    await host._applySessionSetting(one, { model: "api::a2", computerEnabled: false });
    await host._selectConversation(one);
    expect(lastState(host)).toMatchObject({ convId: one, state: { started: true, model: "api::a2", computer: { enabled: false } } });
    await host._selectConversation(two);
    expect(lastState(host)).toMatchObject({ convId: two, state: { started: true, model: "api::b", mode: "ask", computer: { enabled: true, approval: "auto" } } });
    await host._newConversation();
    expect(lastState(host)).toMatchObject({ convId: undefined, state: { started: false, model: "api::b", computer: { enabled: true, approval: "auto" } } });
  });

  it("session state survives an app restart (new provider over the same storage)", async () => {
    desktop();
    const first = await fixture({ enabled: true });
    await first.host._newConversation();
    await first.host._applySessionSetting(null, { computerEnabled: true, computerApproval: "new-apps", agentApproval: "review" });
    const id = await sendFirst(first.host, "persist me", { model: "api::keep", mode: "debug" });
    await first.host._store.flush();
    const second = await fixture({ enabled: true }, { context: first.context, features: first.features, settings: first.settings });
    await second.host._selectConversation(id);
    expect(lastState(second.host).state).toMatchObject({ started: true, model: "api::keep", mode: "debug", agentApproval: "review", computer: { enabled: true, approval: "new-apps" } });
    await second.host._newConversation();
    expect(lastState(second.host).state).toMatchObject({ started: false, agentApproval: "review", computer: { enabled: true, approval: "new-apps" } });
  });

  it("a fork inherits the parent's state and is a started session", async () => {
    desktop();
    const { host, features, settings } = await fixture({ enabled: true });
    await host._newConversation();
    await host._applySessionSetting(null, { computerEnabled: true, computerApproval: "auto", agentApproval: "review" });
    const id = await sendFirst(host, "parent", { model: "api::parent", mode: "plan" });
    await host._applySessionSetting(id, { model: "api::parent2" });
    const fork = await host._store.fork(id);
    await host._selectConversation(fork.id);
    expect(lastState(host)).toMatchObject({ convId: fork.id, state: { started: true, model: "api::parent2", mode: "plan", agentApproval: "review", computer: { enabled: true, approval: "auto" } } });
    const defaultsBefore = settingsSnapshot(features, settings);
    await host._applySessionSetting(fork.id, { model: "api::fork" });
    expect(settingsSnapshot(features, settings)).toBe(defaultsBefore);
    expect(host._store.get(id).composer.model).toBe("api::parent2");
  });

  it("agent mode changes, queue replay and the model fallback never write the defaults", async () => {
    const { host, features, settings } = await fixture({ enabled: true });
    await host._newConversation();
    const id = await sendFirst(host, "go", { model: "api::a", mode: "plan" });
    const before = settingsSnapshot(features, settings);
    await host._noteModeChanged(id, "agent");
    expect(host._store.get(id).composer.mode).toBe("agent");
    expect(settingsSnapshot(features, settings)).toBe(before);
    host._publishFetched([]);
    // (The model fallback of Settings may reset the default model itself; everything else stays.)
    expect(settingsSnapshot(features, { ...settings, model: "api::global-model" })).toBe(before);
    expect(features.newChat?.mode ?? "agent").toBe("agent");
  });

  it("composer edits do not count as activity (session list order is unchanged)", async () => {
    const { host } = await fixture({ enabled: true });
    await host._newConversation();
    const id = await sendFirst(host, "go", { model: "api::a", mode: "agent" });
    const stamp = host._store.get(id).updatedAt;
    await new Promise((resolve) => setTimeout(resolve, 15));
    await host._applySessionSetting(id, { model: "api::other", mode: "ask" });
    expect(host._store.get(id).updatedAt).toBe(stamp);
  });
});

describe("legacy sessions", () => {
  it("follow the global settings, nothing is written until the first edit, which materialises the whole state", async () => {
    desktop();
    const { host, context } = await fixture({ enabled: true, approval: "auto" });
    const store = new ConversationStore(context);
    const old = await store.create();
    await store.update(old.id, { steps: [{ kind: "user", text: "old" } as any], turns: [{ role: "user", text: "old", model: "api::old", mode: "plan" } as any] });
    const fixB = await fixture({ enabled: true, approval: "auto" }, { context });
    const hostB = fixB.host, features = fixB.features;
    await hostB._selectConversation(old.id);
    expect(hostB._store.get(old.id).composer).toBeUndefined();
    expect(lastState(hostB).state).toMatchObject({ started: true, model: "api::old", mode: "plan", fromDefaults: false, computer: { enabled: true, approval: "auto", effective: false, modeBlocked: true } });
    features.computerUse = { ...features.computerUse, approval: "ask" };
    expect(hostB._approvalPolicy(old.id).computer.mode).toBe("ask");
    await hostB._applySessionSetting(old.id, { mode: "agent" });
    const stored = hostB._store.get(old.id).composer;
    expect(stored).toMatchObject({ mode: "agent", model: "api::old", computer: { enabled: true, approval: "ask" } });
    expect(stored.startedAt).toBeGreaterThan(0);
    expect(features.newChat).toBeUndefined();
  });
});

describe("master switch and confirmations", () => {
  it("enabling with the master off is rejected without the confirmation flag and turns the master on with it", async () => {
    desktop();
    const { host, set, features } = await fixture({ enabled: false });
    await host._newConversation();
    expect(await host._applySessionSetting(null, { computerEnabled: true })).toBe(false);
    expect(set).not.toHaveBeenCalled();
    expect(features.newChat).toBeUndefined();
    expect(vscode.window.showWarningMessage).toHaveBeenCalled();
    expect(lastState(host).state.computer).toMatchObject({ enabled: false, masterEnabled: false });
    expect(await host._applySessionSetting(null, { computerEnabled: true, computerMasterConfirmed: true })).toBe(true);
    expect(set).toHaveBeenCalledWith({ computerUse: expect.objectContaining({ enabled: true }) });
    expect(features.computerUse.enabled).toBe(true);
    expect(features.newChat.computerEnabled).toBe(true);
    expect(lastState(host).state.computer).toMatchObject({ enabled: true, masterEnabled: true, effective: true });
  });

  it("turning the chip off never touches the master switch, and the Settings master off blocks every session", async () => {
    desktop();
    const { host, features } = await fixture({ enabled: true });
    await host._newConversation();
    await host._applySessionSetting(null, { computerEnabled: true });
    await host._applySessionSetting(null, { computerEnabled: false });
    // The chip is the "Computer use for new chats" setting, never the master switch.
    expect(features.computerUse.enabled).toBe(true);
    expect(features.newChat.computerEnabled).toBe(false);
    await host._applySessionSetting(null, { computerEnabled: true });
    features.computerUse = { ...features.computerUse, enabled: false };
    expect(lastState(host).state.computer.effective).toBe(true);
    host._sendSessionState();
    expect(lastState(host).state.computer).toMatchObject({ enabled: true, masterEnabled: false, effective: false });
    const id = await sendFirst(host, "go", { model: "api::a", mode: "agent" });
    expect(host._computerOptions(id, { abort: new AbortController() } as any, "api::a")).toBeUndefined();
  });

  it("the chip is not offered outside the desktop app and cannot be enabled there", async () => {
    const { host, features } = await fixture({ enabled: true });
    await host._newConversation();
    expect(lastState(host).state.computer).toMatchObject({ available: false, reason: "not-desktop", effective: false });
    expect(await host._applySessionSetting(null, { computerEnabled: true, computerMasterConfirmed: true })).toBe(false);
    expect(features.newChat).toBeUndefined();
    const id = await sendFirst(host, "go", { model: "api::a", mode: "agent" });
    expect(host._computerOptions(id, { abort: new AbortController() } as any, "api::a")).toBeUndefined();
    expect(vi.mocked(runAgent).mock.calls.at(-1)![0].unavailableTools).toContain("Computer");
  });

  it("computer Full access becomes a default only with its confirmation, never with 'reconfirm Full access'", async () => {
    desktop();
    const plain = await fixture({ enabled: true });
    await plain.host._newConversation();
    expect(await plain.host._applySessionSetting(null, { computerEnabled: true, computerApproval: "full" })).toBe(false);
    expect(plain.features.computerUse.approval).not.toBe("full");
    expect(await plain.host._applySessionSetting(null, { computerApproval: "full", computerFullConfirmed: true })).toBe(true);
    expect(plain.features.computerUse).toMatchObject({ approval: "full", fullAccessAcknowledged: true });
    expect(lastState(plain.host).state.computer).toMatchObject({ approval: "full", fullConfirmed: true });
    await plain.host._newConversation();
    expect(lastState(plain.host).state.computer.approval).toBe("full");

    const strict = await fixture({ enabled: true, reconfirmFullAccess: true });
    await strict.host._newConversation();
    expect(await strict.host._applySessionSetting(null, { computerEnabled: true, computerApproval: "full", computerFullConfirmed: true })).toBe(true);
    expect(strict.features.computerUse.approval).not.toBe("full");
    expect(lastState(strict.host).state.computer).toMatchObject({ approval: "full" });
    // The next new session starts safe again and asks again.
    await strict.host._newConversation();
    expect(lastState(strict.host).state.computer.approval).toBe("ask");
  });

  it("'reconfirm' honours a session's stored Full access only in the app run that confirmed it", async () => {
    desktop();
    const first = await fixture({ enabled: true, reconfirmFullAccess: true });
    await first.host._newConversation();
    await first.host._applySessionSetting(null, { computerEnabled: true, computerApproval: "full", computerFullConfirmed: true });
    const id = await sendFirst(first.host, "go", { model: "api::a", mode: "agent" });
    expect(first.host._store.get(id).composer.computer).toMatchObject({ approval: "full", fullConfirmed: true });
    expect(first.host._sessionComputerConfig(id).approval).toBe("full");
    await first.host._store.flush();
    const second = await fixture({ enabled: true, reconfirmFullAccess: true }, { context: first.context });
    await second.host._selectConversation(id);
    expect(second.host._sessionComputerConfig(id).approval).toBe("ask");
    expect(lastState(second.host).state.computer.approval).toBe("ask");
  });

  it("agent Full access chosen in an unsent session is never a default (it lasts for that unsent session)", async () => {
    const plain = await fixture();
    await plain.host._newConversation();
    await plain.host._applySessionSetting(null, { agentApproval: "allow" });
    expect(plain.features.approvalPolicy.shell.mode).toBe("ask");
    expect(lastState(plain.host).state.agentApproval).toBe("allow");
    const strict = await fixture({ reconfirmFullAccess: true });
    await strict.host._newConversation();
    await strict.host._applySessionSetting(null, { agentApproval: "allow" });
    expect(strict.features.approvalPolicy.shell.mode).toBe("ask");
    expect(lastState(strict.host).state.agentApproval).toBe("allow");
    await strict.host._newConversation();
    expect(lastState(strict.host).state.agentApproval).toBe("ask");
  });
});

describe("what the agent gets", () => {
  it("offers the Computer tool only to sessions that turned it on", async () => {
    desktop();
    const { host } = await fixture({ enabled: true });
    await host._newConversation();
    await host._applySessionSetting(null, { computerEnabled: true });
    const on = await sendFirst(host, "with computer", { model: "api::a", mode: "agent" });
    let options = vi.mocked(runAgent).mock.calls.at(-1)![0];
    expect(options.computer).toMatchObject({ runKey: on });
    expect(options.unavailableTools).not.toContain("Computer");
    await host._newConversation();
    await host._applySessionSetting(null, { computerEnabled: false });
    await sendFirst(host, "without computer", { model: "api::a", mode: "agent" });
    options = vi.mocked(runAgent).mock.calls.at(-1)![0];
    expect(options.computer).toBeUndefined();
    expect(options.unavailableTools).toContain("Computer");
    // Turning it on in the first session again applies to its next message.
    await host._applySessionSetting(on, { computerEnabled: false });
    expect(host._computerOptions(on, { abort: new AbortController() } as any, "api::a")).toBeUndefined();
    await host._applySessionSetting(on, { computerEnabled: true });
    expect(host._computerOptions(on, { abort: new AbortController() } as any, "api::a")).toBeDefined();
  });

  it("the session approval is what the tool and the policy use; the global default stays", async () => {
    desktop();
    const { host, features } = await fixture({ enabled: true, approval: "ask" });
    await host._newConversation();
    await host._applySessionSetting(null, { computerEnabled: true, computerApproval: "auto" });
    const id = await sendFirst(host, "go", { model: "api::a", mode: "agent" });
    const options = host._computerOptions(id, { abort: new AbortController() } as any, "api::a")!;
    expect(options.getSettings().approval).toBe("auto");
    expect(host._approvalPolicy(id).computer.mode).toBe("allow");
    // The unsent edit became the Settings value; the started session keeps its own and a later Settings change does not reach it.
    expect(features.computerUse.approval).toBe("auto");
    features.computerUse = { ...features.computerUse, approval: "ask" };
    expect(options.getSettings().approval).toBe("auto");
    expect(host._approvalPolicy().computer.mode).toBe("ask");
    await host._applySessionSetting(id, { computerApproval: "ask" });
    expect(options.getSettings().approval).toBe("ask");
  });

  it("ignores a switch into Full access while the run is active and refuses actions right after turning it off", async () => {
    desktop();
    const { host } = await fixture({ enabled: true });
    await host._newConversation();
    await host._applySessionSetting(null, { computerEnabled: true, computerApproval: "auto" });
    const id = await sendFirst(host, "go", { model: "api::a", mode: "agent" });
    const options = host._computerOptions(id, { abort: new AbortController() } as any, "api::a")!;
    await host._applySessionSetting(id, { computerApproval: "full", computerFullConfirmed: true });
    expect(host._sessionComputerConfig(id).approval).toBe("full");
    expect(options.getSettings()).toMatchObject({ approval: "auto", fullAccessAcknowledged: false });
    // The next run starts in Full access.
    expect(host._computerOptions(id, { abort: new AbortController() } as any, "api::a")!.getSettings()).toMatchObject({ approval: "full", fullAccessAcknowledged: true });
    await host._applySessionSetting(id, { computerEnabled: false });
    expect(options.getSettings().enabled).toBe(false);
  });

  it("applies the session teams and mode to the run", async () => {
    const { host } = await fixture({ enabled: true });
    await host._newConversation();
    await host._applySessionSetting(null, { teamIds: ["alpha"], mode: "project" });
    await sendFirst(host, "go");
    const options = vi.mocked(runAgent).mock.calls.at(-1)![0];
    expect(options.activeTeamIds).toEqual(["alpha"]);
    expect(options.mode).toBe("project");
  });
});

describe("legacy composer messages", () => {
  it("setMode, selectModel, setApprovalPreset, setActiveTeams and saveModelOptions edit the session on screen", async () => {
    const { host, features, settings } = await fixture({ enabled: true });
    host._store = host._store; // the hub is shared with the handlers below
    await host._newConversation();
    const apply = (patch: any) => host._applySessionSetting(undefined, patch);
    await apply({ mode: "ask" });
    await apply({ model: "api::legacy" });
    await host._setApprovalPreset("review");
    await apply({ teamIds: ["x"] });
    await apply({ modelOptions: { modelId: "api::legacy", values: { reasoning_effort: "high" } } });
    expect(features.newChat.mode).toBe("ask");
    expect(settings.model).toBe("api::legacy");
    expect(features.approvalPolicy.shell.mode).toBe("review");
    expect(features.activeTeamIds).toEqual(["x"]);
    // Model options live under the Settings > Models key of the model (this mock offers no catalog options, so none are stored).
    expect(features.modelOptions?.["api::legacy"]).toBeUndefined();
  });
});

describe("snapshot of sessions that gain content before the first send", () => {
  it("a goal start from a new chat takes the new-session defaults, not the legacy global behaviour", async () => {
    desktop();
    const { host } = await fixture({ enabled: true });
    await host._newConversation();
    await host._applySessionSetting(null, { computerEnabled: false, agentApproval: "ask", model: "api::mydefault" });
    await host._setGoal(undefined, "ship it");
    const id = host._activeId as string;
    const composer = host._store.get(id).composer;
    expect(composer).toMatchObject({ computer: { enabled: false }, agentApproval: "ask" });
    expect(composer.startedAt).toBeGreaterThan(0);
    expect(host._computerOptions(id, { abort: new AbortController() } as any, "api::a")).toBeUndefined();
  });
  it("a record that already carries a goal or workspace root but has no steps is still snapshotted on first submit", async () => {
    desktop();
    const { host } = await fixture({ enabled: true });
    await host._applySessionSetting(null, { computerEnabled: false });
    const conv = await host._store.create();
    await host._store.update(conv.id, { workspaceRoot: "/wt", goal: { objective: "x", status: "active", tokensUsed: 0, updatedAt: 1 } });
    await host._snapshotComposer(conv.id);
    expect(host._store.get(conv.id).composer).toMatchObject({ computer: { enabled: false } });
    expect(host._resolve(conv.id).legacy).toBe(false);
  });
});

describe("started sessions keep their stored values", () => {
  it("an unrelated edit does not rewrite a stored model that is temporarily missing from the model list", async () => {
    desktop();
    const { host } = await fixture({ enabled: true });
    await host._newConversation();
    const id = await sendFirst(host, "hi", { model: "ollama::llama", mode: "agent" });
    host._fetchedCache = [{ providerId: "ollama", ids: [] }];
    host._buildModelList = () => [{ id: "api::global-model" }];
    await host._applySessionSetting(id, { computerEnabled: false });
    expect(host._store.get(id).composer.model).toBe("ollama::llama");
  });
});

const agentRules = (over: Record<string, any> = {}) => ({
  ...Object.fromEntries(["shell", "edits", "delete", "mcp", "web", "outside"].map((k) => [k, { mode: "ask", allowlist: [], denylist: [] }])), ...over,
}) as any;

describe("persona per session and as the new-session default", () => {
  it("a persona picked in an unsent session becomes the default of later new sessions and the prompt of the session that starts with it", async () => {
    const { host, features } = await fixture({ enabled: true });
    const realPersonaPrompt = (SidebarProvider.prototype as any)._personaPromptFor;
    host._personaPromptFor = realPersonaPrompt;
    await host._newConversation();
    await host._setPersona("reviewer");
    // The default persona of Settings > Personas IS the new-chat persona now.
    expect(features.activePersonaId).toBe("reviewer");
    host._view.webview.postMessage.mockClear();
    await host._newConversation();
    expect(lastState(host).state.personaId).toBe("reviewer");
    const id = await sendFirst(host, "hello", { model: "api::a", mode: "agent" });
    expect(host._store.get(id).composer.personaId).toBe("reviewer");
    expect(host._store.get(id).personaId).toBe("reviewer");
    expect(realPersonaPrompt.call(host, id, features)).toContain("REVIEWER");
  });

  it("after the first step the persona is locked, other sessions and the defaults are unaffected", async () => {
    const { host, features } = await fixture({ enabled: true });
    await host._newConversation();
    await host._setPersona("reviewer");
    const id = await sendFirst(host, "hello", { model: "api::a", mode: "agent" });
    await host._store.update(id, { steps: [{ kind: "user", text: "hello" }] as any });
    await host._applySessionSetting(id, { personaId: "default" });
    expect(host._store.get(id).composer.personaId).toBe("reviewer");
    expect(features.activePersonaId).toBe("reviewer");
  });

  it("an old session keeps its persona; an unknown persona is refused; Settings default wins again when it changes", async () => {
    const { host, features } = await fixture({ enabled: true });
    const legacy = await host._store.create("reviewer");
    await host._store.update(legacy.id, { steps: [{ kind: "user", text: "x" }] as any });
    expect(host._resolve(legacy.id).personaId).toBe("reviewer");
    await host._newConversation();
    expect(await host._applySessionSetting(undefined, { personaId: "nope" })).toBe(false);
    await host._applySessionSetting(undefined, { personaId: "reviewer" });
    expect(host._resolve(undefined).personaId).toBe("reviewer");
    features.activePersonaId = "reviewer";
    expect(host._resolve(undefined).personaId).toBe("reviewer");
  });
});

describe("Custom approval rules per session", () => {
  const rules = agentRules({ shell: { mode: "allow", allowlist: ["git status"], denylist: ["rm *"] }, edits: { mode: "deny", allowlist: [], denylist: [] } });

  it("rules saved in an unsent session are the default of new sessions; edits after the first message stay in that session", async () => {
    desktop();
    const { host, features } = await fixture({ enabled: true });
    await host._newConversation();
    expect(await host._applySessionSetting(undefined, { agentRules: rules })).toBe(true);
    // The Custom rules of an unsent chat are the Settings > Behavior rules.
    expect(features.approvalPolicy.shell).toEqual({ mode: "allow", allowlist: ["git status"], denylist: ["rm *"] });
    expect(features.approvalPolicy.edits.mode).toBe("deny");
    expect(host._approvalPolicy(null).shell).toEqual({ mode: "allow", allowlist: ["git status"], denylist: ["rm *"] });
    const first = await sendFirst(host, "hi", { model: "api::a", mode: "agent" });
    expect(host._store.get(first).composer).toMatchObject({ agentApproval: "custom", agentRules: rules });
    // A session-only change after the first message does not reach the defaults or other sessions.
    const changed = agentRules({ shell: { mode: "deny", allowlist: [], denylist: [] } });
    await host._applySessionSetting(first, { agentRules: changed });
    expect(host._approvalPolicy(first).shell.mode).toBe("deny");
    expect(features.approvalPolicy.shell.mode).toBe("allow");
    await host._newConversation();
    expect(host._approvalPolicy(null).shell.mode).toBe("allow");
    expect(lastState(host).state).toMatchObject({ agentApproval: "custom", agentRulesCustomised: false });
    // The tool-level evaluation uses the session's rules
    expect(host._evaluatePolicy("Shell", { command: "git status" }, "/workspace", first)).toBe("deny");
    expect(host._evaluatePolicy("Shell", { command: "git status" }, "/workspace", null)).toBe("allow");
    expect(host._evaluatePolicy("Write", { path: "a.ts", contents: "" }, "/workspace", null)).toBe("deny");
  });

  it("the inline card edits the session's own rules, not the global ones, once the session has Custom rules of its own", async () => {
    const { host, features } = await fixture({ enabled: true });
    await host._newConversation();
    await host._applySessionSetting(undefined, { agentRules: rules });
    const id = await sendFirst(host, "hi", { model: "api::a", mode: "agent" });
    // Own rules for the started session (an edit after the first message).
    await host._applySessionSetting(id, { agentRules: agentRules({ ...rules, shell: { mode: "allow", allowlist: ["git status"], denylist: ["rm *"] } }) });
    const resolve = vi.fn();
    host._sessions.set(id, { pendingApprovals: new Map([["r1", { info: { requestId: "r1", convId: id, actionType: "shell", toolName: "Shell" }, resolve }]]) });
    await host._resolveApproval({ requestId: "r1", approve: true, pattern: "pnpm test", addPattern: "allow" });
    // The rules saved in the unsent chat are the Settings rules, and the session never made rules of its own: the card edits Settings.
    expect(host._store.get(id).composer.agentRules.shell.allowlist).toEqual(["git status", "pnpm test"]);
    expect(features.approvalPolicy.shell.allowlist).toEqual(["git status"]);
    expect(resolve).toHaveBeenCalledWith(true);
  });

  it("a session that never saved rules still follows the global Settings rules when it is on Custom", async () => {
    const { host, features } = await fixture({ enabled: true });
    await host._newConversation();
    await host._applySessionSetting(undefined, { agentApproval: "custom" });
    features.approvalPolicy = { ...features.approvalPolicy, shell: { mode: "allow", allowlist: [], denylist: [] } };
    expect(host._approvalPolicy(null).shell.mode).toBe("allow");
    host._sendSessionState();
    expect(lastState(host).state).toMatchObject({ agentApproval: "custom", agentRulesCustomised: false });
  });
});

describe("Custom computer-use rules per session", () => {
  const custom = (over: Record<string, any> = {}) => {
    const base = { ...DEFAULT_COMPUTER_USE, enabled: true };
    return { ...normalizeCustom(base), approval: "auto", allowedApps: ["calc"], maxActionsPerRun: 5, ...over } as any;
  };

  it("saved in an unsent session: they are the Settings > Computer use values; the effective settings follow them", async () => {
    desktop();
    const { host, features, set } = await fixture({ enabled: true, approval: "ask" });
    await host._newConversation();
    const mine = custom({ permissions: { ...DEFAULT_COMPUTER_USE.permissions, left_click: "deny" } });
    expect(await host._applySessionSetting(undefined, { computerEnabled: true, computerCustom: mine })).toBe(true);
    // Settings > Computer use now holds the rules, and "Computer use for new chats" is on.
    expect(set).toHaveBeenCalled();
    expect(features.computerUse).toMatchObject({ approval: "auto", allowedApps: ["calc"], maxActionsPerRun: 5, enabled: true });
    expect(features.computerUse.permissions.left_click).toBe("deny");
    expect(features.newChat.computerEnabled).toBe(true);
    const effective = host._sessionComputerConfig(undefined as any);
    expect(effective).toMatchObject({ approval: "auto", allowedApps: ["calc"], maxActionsPerRun: 5 });
    expect(effective.permissions.left_click).toBe("deny");
    expect(lastState(host).state.computer).toMatchObject({ approval: "auto", customised: false });
    const id = await sendFirst(host, "go", { model: "api::a", mode: "agent" });
    const options = host._computerOptions(id, { abort: new AbortController() } as any, "api::a");
    expect(options?.getSettings()).toMatchObject({ approval: "auto", allowedApps: ["calc"] });
    expect(options?.getSettings().permissions.left_click).toBe("deny");
    // An edit in the started session stays there and does not touch Settings.
    await host._applySessionSetting(id, { computerCustom: custom({ allowedApps: ["paint"] }) });
    expect(host._sessionComputerConfig(id).allowedApps).toEqual(["paint"]);
    expect(features.computerUse.allowedApps).toEqual(["calc"]);
    // A later new chat follows Settings.
    await host._newConversation();
    await host._applySessionSetting(undefined, { computerApproval: "ask" });
    expect(features.computerUse.approval).toBe("ask");
    expect(host._sessionComputerConfig(undefined as any).allowedApps).toEqual(["calc"]);
  });

  it("Custom rules never grant Full access and the master switch stays a hard gate", async () => {
    desktop();
    const { host, features } = await fixture({ enabled: true });
    await host._newConversation();
    await host._applySessionSetting(undefined, { computerEnabled: true, computerCustom: { ...custom(), approval: "full" } as any });
    expect(host._sessionComputerConfig(undefined as any).approval).not.toBe("full");
    features.computerUse = { ...features.computerUse, enabled: false };
    expect(host._computerOptions("c1", { abort: new AbortController() } as any, "api::a")).toBeUndefined();
  });

  it("'Always allow this app' on a session with its own Custom rules adds the app to that session's allowed list only", async () => {
    desktop();
    const { host, features } = await fixture({ enabled: true });
    await host._newConversation();
    await host._applySessionSetting(undefined, { computerEnabled: true });
    const id = await sendFirst(host, "go", { model: "api::a", mode: "agent" });
    await host._applySessionSetting(id, { computerCustom: custom({ allowedApps: [] }) });
    const resolve = vi.fn();
    host._sessions.set(id, { pendingApprovals: new Map([["r2", { info: { requestId: "r2", convId: id, actionType: "computer", toolName: "Computer", consent: { kind: "app", app: "notepad", title: "", detail: "" } }, resolve }]]) });
    await host._resolveApproval({ requestId: "r2", approve: true, addPattern: "allow" });
    expect(host._sessionComputerConfig(id).allowedApps).toEqual(["notepad"]);
    expect(features.computerUse.allowedApps).toEqual([]);
  });
});

describe("legacy new-session defaults migrate into Settings once", () => {
  it("moves the hidden record into the Settings values, removes it and never runs again", async () => {
    const context = { globalState: memento(), workspaceState: memento() };
    context.globalState.values.set("ocursor.sessionDefaults.v1", { model: "api::old", mode: "plan", personaId: "reviewer", teamIds: ["tx"], agentApproval: "review", computer: { enabled: true, approval: "auto" } });
    const { host, features, settings, context: ctx } = await fixture({ enabled: true }, { context });
    await host._workflowReady;
    expect(settings.model).toBe("api::old");
    expect(features.activePersonaId).toBe("reviewer");
    expect(features.activeTeamIds).toEqual(["tx"]);
    expect(features.newChat).toMatchObject({ mode: "plan", computerEnabled: true });
    expect(features.approvalPolicy.shell.mode).toBe("review");
    expect(features.computerUse.approval).toBe("auto");
    expect(ctx.globalState.values.has("ocursor.sessionDefaults.v1")).toBe(false);
    expect(ctx.globalState.values.get("ocursor.sessionDefaults.migrated")).toBe(true);
    // A hand-written record appearing later is ignored: the migration already happened.
    ctx.globalState.values.set("ocursor.sessionDefaults.v1", { mode: "ask" });
    const again = await fixture({ enabled: true }, { context: ctx });
    await again.host._workflowReady;
    expect(again.features.newChat?.mode).toBeUndefined();
  });

  it("garbage in the legacy record is harmless and still clears it", async () => {
    const context = { globalState: memento(), workspaceState: memento() };
    context.globalState.values.set("ocursor.sessionDefaults.v1", "garbage");
    const { host, features, context: ctx } = await fixture({ enabled: true }, { context });
    await host._workflowReady;
    expect(features.newChat).toBeUndefined();
    expect(ctx.globalState.values.has("ocursor.sessionDefaults.v1")).toBe(false);
  });
});

describe("renaming and pinned order in the provider", () => {
  it("a typed title is normalised, flagged as the user's, keeps the recency stamp, and survives the first-message title writers", async () => {
    const { host } = await fixture({ enabled: true });
    const conv = await host._store.create();
    await host._store.update(conv.id, { title: "Auto", steps: [{ kind: "user", text: "hello there" }] as any, turns: [{ role: "user", text: "hello there" }] as any });
    const stamp = host._store.get(conv.id).updatedAt;
    await new Promise((resolve) => setTimeout(resolve, 15));
    await host._renameConversation(conv.id, "  My   title ");
    expect(host._store.get(conv.id)).toMatchObject({ title: "My title", titleSource: "user", updatedAt: stamp });
    expect(host._sendConversations).toHaveBeenCalled();
    // The AI title guard.
    expect(host._store.get(conv.id).titleSource).toBe("user");
    // Invalid input is ignored.
    await host._renameConversation(conv.id, 42);
    await host._renameConversation(undefined, "x");
    expect(host._store.get(conv.id).title).toBe("My title");
  });

  it("an empty title resets to the title of the first message and clears the flag", async () => {
    const { host } = await fixture({ enabled: true });
    const conv = await host._store.create();
    await host._store.update(conv.id, { steps: [{ kind: "user", text: "Explain the build" }] as any, turns: [{ role: "user", text: "Explain the build" }] as any });
    await host._renameConversation(conv.id, "Mine");
    await host._renameConversation(conv.id, "   ");
    expect(host._store.get(conv.id).titleSource).toBeUndefined();
    expect(host._store.get(conv.id).title).toContain("Explain the build");
    const blank = await host._store.create();
    await host._renameConversation(blank.id, "x");
    await host._renameConversation(blank.id, "");
    expect(host._store.get(blank.id).title).toBe("New Chat");
  });

  it("the first message does not replace a typed title", async () => {
    const { host } = await fixture({ enabled: true });
    await host._newConversation();
    const conv = await host._store.create();
    await host._renameConversation(conv.id, "Pre-named");
    host._activeId = conv.id;
    await sendFirst(host, "something else entirely", { model: "api::a", mode: "agent" });
    expect(host._store.get(conv.id).title).toBe("Pre-named");
  });

  it("reorderPinned numbers the pinned sessions in the given order and ignores unpinned ones", async () => {
    const { host } = await fixture({ enabled: true });
    const [a, b, c, plain] = [await host._store.create(), await host._store.create(), await host._store.create(), await host._store.create()];
    for (const [i, conv] of [a, b, c].entries()) await host._store.update(conv.id, { pinnedAt: 100 + i });
    await host._reorderPinned([c.id, plain.id, a.id, b.id, a.id, 5]);
    expect(host._store.get(c.id).pinOrder).toBe(0);
    expect(host._store.get(a.id).pinOrder).toBe(1);
    expect(host._store.get(b.id).pinOrder).toBe(2);
    expect(host._store.get(plain.id).pinOrder).toBeUndefined();
  });

  it("reorderPinned renumbers pinned sessions missing from a partial list after the received ones", async () => {
    const { host } = await fixture({ enabled: true });
    const [a, b, c] = [await host._store.create(), await host._store.create(), await host._store.create()];
    for (const [i, conv] of [a, b, c].entries()) await host._store.update(conv.id, { pinnedAt: 100 + i, pinOrder: 5 });
    await host._reorderPinned([c.id]);
    expect([c, a, b].map((x) => host._store.get(x.id).pinOrder)).toEqual([0, 1, 2]);
  });

  it("the group order is stored host-side, validated, and reported with the list", async () => {
    const { host, context } = await fixture({ enabled: true });
    await host._groupOrder.set(["folder:a", "pinned", "folder:b"]);
    expect(context.globalState.values.get("ocursor.sidebarGroupOrder.v1")).toEqual(["folder:a", "folder:b"]);
    expect(host._groupOrder.get()).toEqual(["folder:a", "folder:b"]);
  });
});

describe("fork from a message", () => {
  it("keeps the copy to the chosen message and leaves the original whole", async () => {
    const { host } = await fixture({ enabled: true });
    await host._newConversation();
    const id = await sendFirst(host, "first", { model: "api::a", mode: "agent" });
    await host._store.update(id, { turns: [
      { role: "user", text: "one" }, { role: "assistant", blocks: [{ kind: "text", text: "answer one" }] },
      { role: "user", text: "two" }, { role: "assistant", blocks: [{ kind: "text", text: "answer two" }] },
    ] });
    await host._forkConversation(id, 1);
    const copy = host._store.peek(host._activeId);
    expect(host._activeId).not.toBe(id);
    expect(copy.forkedFrom).toBe(id);
    expect(copy.turns.map((turn: { role: string }) => turn.role)).toEqual(["user", "assistant"]);
    expect(host._store.peek(id).turns).toHaveLength(4);
  });
});
