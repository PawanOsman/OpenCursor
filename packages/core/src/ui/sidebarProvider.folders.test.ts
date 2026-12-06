/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarProvider } from "./sidebarProvider";
import { runAgent } from "../agent/loop";
import { generateTitle } from "../agent/provider";
import * as oauth from "../agent/oauth";
import { DEFAULT_APPROVAL } from "../agent/approvalPolicy";
import { MODEL_CATALOG } from "../stores/featureStore";
import { FileMemento, createFakeBackend, seedFolder } from "../stores/fakeFolderBackend";
import { findWorkspaceRoot, getWorkspaceRoot, hasWorkspaceFolder, setFallbackWorkspaceRoot } from "../context/workspaceUtils";
import { RunJournal } from "../stores/runJournal";
import type { WorkspaceController, WorkspaceSwitchOptions } from "../shared/sessionFolders";

const host = vi.hoisted(() => ({ folders: undefined as { uri: { fsPath: string } }[] | undefined }));
vi.mock("vscode", () => ({
  env: { appName: "Visual Studio Code" },
  window: { showWarningMessage: vi.fn(), showErrorMessage: vi.fn(), showInformationMessage: vi.fn(), state: { focused: true }, tabGroups: { all: [] } },
  commands: { executeCommand: vi.fn() },
  workspace: { get workspaceFolders() { return host.folders; } },
  Uri: { parse: (value: string) => ({ fsPath: value }), file: (value: string) => ({ fsPath: value }) },
}));
vi.mock("../agent/loop", () => ({ runAgent: vi.fn() }));
vi.mock("../agent/provider", () => ({ generateTitle: vi.fn(), listModels: vi.fn() }));
vi.mock("../stores/featureStore", () => ({ MODEL_CATALOG: [], optionsToParams: () => ({}), kindMatches: (a: string, b: string) => a === b, providerEnabled: (p: any) => p.enabled !== false }));
vi.mock("../agent/llamacpp", () => ({ ensureLoaded: vi.fn(), serverUrlFor: () => "http://local" }));
vi.mock("../agent/ollama", () => ({ ollamaOpenAIBase: () => "http://ollama" }));
vi.mock("../agent/oauth", () => ({ isConnected: vi.fn(() => true), OAUTH_LABEL: { codex: "Codex" } }));
vi.mock("../stores/usageStore", () => ({ recordUsage: vi.fn() }));
vi.mock("../integrations/hooksRunner", () => ({ runHooks: vi.fn(), runBlockingHooks: vi.fn(async () => undefined) }));
vi.mock("../agent/personas", () => ({ allPersonas: () => [], visiblePersonas: () => [], getPersona: () => ({ prompt: "test prompt" }) }));
vi.mock("../stores/pendingChanges", () => ({ pendingChanges: { rejectAll: vi.fn(), rejectAllSettled: vi.fn(async () => ({ reverted: [], failed: [] })), discardScope: vi.fn(async () => 0), list: vi.fn(() => []), get: vi.fn(), has: vi.fn(() => false) } }));
vi.mock("./fileIcons", () => ({}));
vi.mock("../context/mentions", () => ({ resolveMentions: vi.fn(), invalidateMentionCaches: vi.fn() }));
vi.mock("../logging", () => ({ getLog: () => ({ appendLine: vi.fn() }), logError: vi.fn() }));

let root: string;
const dir = (name: string) => path.join(root, "projects", name);
beforeEach(() => {
  vi.clearAllMocks();
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ocursor-provider-folders-"));
  vi.mocked(oauth.isConnected).mockReturnValue(true);
  MODEL_CATALOG.length = 0;
  host.folders = undefined;
  setFallbackWorkspaceRoot("/neutral");
  void generateTitle;
});
afterEach(() => { setFallbackWorkspaceRoot(undefined); fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

type Message = { type: string; [key: string]: any };

/** Boots the provider in `boot`, seeds other folders first, and gives it a controller that behaves like the desktop's switchWorkspace. */
async function fixture(boot: string | undefined, seeds: { folder: string | undefined; titles: string[] }[] = [], existing: string[] = []) {
  const backend = createFakeBackend(root, seeds.flatMap((seed) => seed.folder ? [seed.folder] : []));
  const seeded = new Map<string | undefined, Awaited<ReturnType<typeof seedFolder>>>();
  for (const seed of seeds) seeded.set(seed.folder, await seedFolder(backend, seed.folder, seed.titles, { meta: true }));
  const handle = await backend.open(backend.keyFor(boot));
  host.folders = boot ? [{ uri: { fsPath: boot } }] : undefined;
  const context = { globalState: new FileMemento(path.join(root, "global-state.json")), workspaceState: handle.workspaceState, storageUri: { fsPath: handle.storageDir }, globalStorageUri: { fsPath: root } };
  const features = { providers: [{ id: "api", kind: "anthropic", enabled: true, baseUrl: "https://api.example.test" }], llamacppModels: [], autoGenerateTitles: false, hooks: [], subagents: [], approvalPolicy: structuredClone(DEFAULT_APPROVAL), maxAgentSteps: 10 };
  const provider = new SidebarProvider(context as never, { getSettings: () => ({ model: "api::model", maxResponseLength: 0 }), getProviderKey: async () => "test-key" } as never,
    { get: () => features, allModels: () => [], optionsFor: () => [] } as never, { backend, initialFolder: boot }) as any;
  const posted: Message[] = [];
  provider._view = { webview: { postMessage: vi.fn((message: Message) => { posted.push(message); return true; }) } };
  provider._personaPromptFor = () => "test prompt";
  provider._contextTokensFor = () => 8000;
  provider._modelsForProvider = () => [];
  provider.featureStore.optionsFor = () => [];
  provider._resolveProviderForModel = vi.fn(async () => ({ baseUrl: "https://api.example.test", apiKey: "test", model: "test", anthropic: false }));
  const present = new Set(existing);
  const state = { current: boot as string | undefined };
  const controller: WorkspaceController = {
    current: () => state.current,
    exists: vi.fn(async (folder: string) => present.has(folder)),
    switchTo: vi.fn(async (target: string | null, options?: WorkspaceSwitchOptions) => {
      const next = target ?? undefined;
      const changed = next !== state.current;
      state.current = next;
      host.folders = next ? [{ uri: { fsPath: next } }] : undefined;
      await provider.activateFolder(next, options);
      return { workspace: next, changed };
    }),
  };
  provider.setWorkspaceController(controller);
  await provider._workflowReady;
  await provider._store.scan();
  return { provider, controller, posted, seeded, backend, state, hub: provider._store };
}
const ofType = (posted: Message[], type: string) => posted.filter((message) => message.type === type);

describe("sessions of every folder in one list", () => {
  it("sends all folders beside the list and marks the opened one", async () => {
    const { provider, posted } = await fixture(dir("a"), [{ folder: dir("b"), titles: ["B one"] }, { folder: undefined, titles: ["Loose"] }], [dir("b")]);
    await provider._newConversation();
    const conversation = await provider._store.create();
    await provider._store.update(conversation.id, { title: "A one" });
    posted.length = 0;
    provider._sendConversations();
    const message = ofType(posted, "conversations")[0];
    expect(message.list.map((item: any) => item.title).sort()).toEqual(["A one", "B one", "Loose"]);
    expect(message.folders.map((folder: any) => [folder.name, folder.current]).sort()).toEqual([["No folder", false], ["a", true], ["b", false]]);
    expect(message.currentFolderId).toBe(message.folders.find((folder: any) => folder.current).id);
    expect(message.list.every((item: any) => typeof item.folderId === "string")).toBe(true);
  });

  it("keeps the VS Code message shape (no folder fields) with a single store", async () => {
    const context = { globalState: new FileMemento(path.join(root, "g.json")), workspaceState: new FileMemento(path.join(root, "w.json")) };
    const provider = new SidebarProvider(context as never, {} as never, { get: () => ({}) } as never) as any;
    const posted: Message[] = [];
    provider._view = { webview: { postMessage: (message: Message) => { posted.push(message); } } };
    provider._sendConversations();
    expect(posted[0]).toEqual({ type: "conversations", list: [], activeId: undefined, runningConvIds: [] });
  });
});

describe("opening a session of another folder", () => {
  it("switches the folder live, then loads that session without flashing another one", async () => {
    const { provider, controller, posted, seeded, state } = await fixture(dir("a"), [{ folder: dir("b"), titles: ["B one", "B two"] }], [dir("b")]);
    const target = seeded.get(dir("b"))!.ids[0];
    posted.length = 0;
    await provider._selectConversation(target);
    expect(controller.switchTo).toHaveBeenCalledWith(dir("b"), { selectConversationId: target });
    expect(state.current).toBe(dir("b"));
    expect(provider._activeId).toBe(target);
    const phases = ofType(posted, "folderSwitch").map((message) => message.phase);
    expect(phases).toEqual(["start", "done"]);
    const initial = ofType(posted, "initialState");
    expect(initial).toHaveLength(1);
    expect(initial[0].activeId).toBe(target);
    expect(initial[0].folders.find((folder: any) => folder.current).path).toBe(dir("b"));
    expect(ofType(posted, "loadConversation")).toHaveLength(0);
    // The order is: start, state for the selected session, done.
    const order = posted.map((message) => message.type);
    expect(order.indexOf("folderSwitch")).toBeLessThan(order.indexOf("initialState"));
    expect(order.lastIndexOf("folderSwitch")).toBeGreaterThan(order.indexOf("initialState"));
  });

  it("opens the no-folder bucket live for a no-folder session", async () => {
    const { provider, controller, seeded } = await fixture(dir("a"), [{ folder: undefined, titles: ["Loose"] }]);
    await provider._selectConversation(seeded.get(undefined)!.ids[0]);
    expect(controller.switchTo).toHaveBeenCalledWith(null, { selectConversationId: seeded.get(undefined)!.ids[0] });
    expect(provider._store.currentFolderId()).toBe("none");
  });

  it("selecting a session of the opened folder never touches the controller", async () => {
    const { provider, controller } = await fixture(dir("a"));
    const conversation = await provider._store.create();
    await provider._selectConversation(conversation.id);
    expect(controller.switchTo).not.toHaveBeenCalled();
    expect(provider._activeId).toBe(conversation.id);
  });

  it("shows a session whose folder no longer exists read-only, and refuses to run it", async () => {
    const { provider, controller, posted, seeded } = await fixture(dir("a"), [{ folder: dir("gone"), titles: ["Old"] }], []);
    const id = seeded.get(dir("gone"))!.ids[0];
    posted.length = 0;
    await provider._selectConversation(id);
    expect(controller.switchTo).not.toHaveBeenCalled();
    expect(provider._activeId).toBe(id);
    expect(ofType(posted, "loadConversation")[0]).toMatchObject({ activeId: id });
    await provider._submitMessage({ convId: id, text: "can you still run?" });
    expect(runAgent).not.toHaveBeenCalled();
    expect(ofType(posted, "error").at(-1)!.message).toMatch(/no longer exists/);
    // Store-only actions keep working.
    await provider._store.update(id, { title: "Renamed" });
    expect(provider._store.getMetadata(id)?.title).toBe("Renamed");
  });

  it("shows a session of an unknown folder read-only too", async () => {
    const { provider, posted, backend } = await fixture(dir("a"));
    const lost = await seedFolder(backend, dir("mystery"), ["Orphan"]);
    await provider._store.scan();
    // scan() already ran once; build a fresh index entry for the late arrival.
    (provider._store as any).scanning = undefined;
    await provider._store.scan();
    posted.length = 0;
    await provider._selectConversation(lost.ids[0]);
    await provider._submitMessage({ convId: lost.ids[0], text: "hi" });
    expect(runAgent).not.toHaveBeenCalled();
    expect(ofType(posted, "error").at(-1)!.message).toMatch(/unknown/i);
  });
});

describe("new chats and group actions", () => {
  it("newConversation with another folder switches there and shows an empty chat; the first send lands in that folder", async () => {
    const { provider, controller, posted, hub, seeded } = await fixture(dir("a"), [{ folder: dir("b"), titles: ["B one"] }], [dir("b")]);
    const folderB = hub.folders().find((folder: any) => folder.path === dir("b"));
    posted.length = 0;
    await provider._newConversationIn(folderB.id);
    expect(controller.switchTo).toHaveBeenCalledWith(dir("b"), { newChat: true });
    expect(provider._activeId).toBeUndefined();
    expect(ofType(posted, "initialState")[0].activeId).toBeUndefined();
    vi.mocked(runAgent).mockResolvedValueOnce(undefined);
    await provider._submitMessage({ convId: null, text: "first message", requestId: "r1" });
    await vi.waitFor(() => expect(runAgent).toHaveBeenCalled());
    const created = hub.list({ archived: false }).find((item: any) => item.id !== seeded.get(dir("b"))!.ids[0]);
    expect(hub.folderOf(created.id).path).toBe(dir("b"));
  });

  it("a send racing a folder switch waits for it and lands in the folder it ends in", async () => {
    const { provider, hub } = await fixture(dir("a"), [{ folder: dir("b"), titles: ["B one"] }], [dir("b")]);
    vi.mocked(runAgent).mockResolvedValueOnce(undefined);
    const switching = provider.activateFolder(dir("b"), { newChat: true });
    const sending = provider._submitMessage({ convId: null, text: "while switching", requestId: "race" });
    await Promise.all([switching, sending]);
    await vi.waitFor(() => expect(runAgent).toHaveBeenCalled());
    const created = hub.list({ archived: false }).find((item: any) => item.title !== "B one");
    expect(hub.folderOf(created.id).path).toBe(dir("b"));
  });

  it("folderAction open switches without selecting a session; a folder that vanished is refused", async () => {
    const { provider, controller, hub } = await fixture(dir("a"), [{ folder: dir("b"), titles: ["B one"] }, { folder: dir("gone"), titles: ["G"] }], [dir("b")]);
    await provider._folderAction(hub.folders().find((folder: any) => folder.path === dir("b")).id, "open");
    expect(controller.switchTo).toHaveBeenCalledWith(dir("b"), {});
    vi.mocked(controller.switchTo).mockClear();
    await provider._folderAction(hub.folders().find((folder: any) => folder.path === dir("gone")).id, "open");
    expect(controller.switchTo).not.toHaveBeenCalled();
    expect(hub.folders().find((folder: any) => folder.path === dir("gone")).exists).toBe(false);
  });
});

describe("actions on a session of another folder", () => {
  it("archive, fork and delete change only the owning folder's store", async () => {
    const { provider, hub, seeded, backend } = await fixture(dir("a"), [{ folder: dir("b"), titles: ["B one", "B two"] }], [dir("b")]);
    const [one, two] = seeded.get(dir("b"))!.ids;
    await hub.update(one, { archivedAt: Date.now() });
    expect(hub.list({ archived: true }).map((item: any) => item.id)).toEqual([one]);
    const fork = await hub.fork(two);
    expect(hub.folderOf(fork.id).path).toBe(dir("b"));
    expect(hub.list({ archived: false }).filter((item: any) => hub.folderOf(item.id).current)).toEqual([]);
    // Delete removes the run journal from the folder that owns the session, not from the opened one.
    const journal = new RunJournal(path.join(seeded.get(dir("b"))!.storageDir, "runs"), two);
    await journal.append({ type: "run-start", at: 1 });
    expect(fs.existsSync(journal.file)).toBe(true);
    await provider._deleteConversation(two);
    expect(fs.existsSync(journal.file)).toBe(false);
    expect(hub.has(two)).toBe(false);
    expect(hub.has(fork.id)).toBe(true);
    expect(backend.opens.filter((key) => key === backend.keyFor(dir("a")))).toHaveLength(1);
  });

  it("search finds sessions and transcripts in every folder and flags partial results", async () => {
    const { provider, posted } = await fixture(dir("a"), [{ folder: dir("b"), titles: ["Needle title"] }, { folder: dir("c"), titles: ["quiet"] }], [dir("b"), dir("c")]);
    posted.length = 0;
    provider._searchConversations({ query: "hello quiet", archived: false, requestId: "q1" });
    await vi.waitFor(() => expect(ofType(posted, "conversationSearchResults").at(-1)?.partial).toBe(false));
    const results = ofType(posted, "conversationSearchResults");
    expect(results.every((message) => message.requestId === "q1")).toBe(true);
    expect(results.slice(0, -1).every((message) => message.partial === true)).toBe(true);
    expect(results.at(-1)!.list.map((item: any) => item.title)).toEqual(["quiet"]);
  });
});

describe("a run keeps its folder while another is opened", () => {
  async function startRun(fx: Awaited<ReturnType<typeof fixture>>, convId: string) {
    const seen: { before: { root: string; has: boolean }; after?: { root: string; has: boolean; found: string | undefined } } = { before: { root: "", has: false } };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(runAgent).mockImplementationOnce((async (options: any) => {
      seen.before = { root: getWorkspaceRoot(), has: hasWorkspaceFolder() };
      await options.onRunEvent?.({ type: "tool-call", at: 1, data: { runId: "run-1" } });
      await gate;
      seen.after = { root: getWorkspaceRoot(), has: hasWorkspaceFolder(), found: findWorkspaceRoot() };
      await options.onRunEvent?.({ type: "tool-call", at: 2, data: { runId: "run-1" } });
    }) as never);
    const running = fx.provider._handleMessage("work", undefined, { convId });
    await vi.waitFor(() => expect(seen.before.root).not.toBe(""));
    return { seen, release, running };
  }

  it("tool paths, the run journal and the transcript stay in folder A after switching to B", async () => {
    const fx = await fixture(dir("a"), [{ folder: dir("b"), titles: ["B one"] }], [dir("b")]);
    const inA = await fx.provider._store.create();
    const aStorage = fx.hub.storageDirFor(inA.id);
    const run = await startRun(fx, inA.id);
    expect(run.seen.before.root).toBe(path.resolve(dir("a")));
    await fx.controller.switchTo(dir("b"));
    expect(fx.state.current).toBe(dir("b"));
    expect(getWorkspaceRoot()).toBe(dir("b"));
    // The run is still listed as running while B is the opened folder.
    fx.posted.length = 0;
    fx.provider._sendConversations();
    expect(ofType(fx.posted, "conversations")[0].runningConvIds).toContain(inA.id);
    run.release();
    await run.running;
    expect(run.seen.after).toMatchObject({ root: path.resolve(dir("a")), has: true });
    const journalDir = path.join(aStorage!, "runs");
    expect(fs.readdirSync(journalDir)).toHaveLength(1);
    expect(fs.existsSync(path.join(fx.hub.storageDirFor(fx.seeded.get(dir("b"))?.ids[0])!, "runs"))).toBe(false);
    // The result is saved in A's store.
    expect(fx.hub.get(inA.id)?.turns.length).toBeGreaterThan(0);
    expect(fx.hub.folderOf(inA.id).path).toBe(dir("a"));
  });

  it("a chat without a folder keeps having no folder after switching to a real one", async () => {
    const fx = await fixture(undefined, [{ folder: dir("b"), titles: ["B one"] }], [dir("b")]);
    const loose = await fx.provider._store.create();
    const run = await startRun(fx, loose.id);
    expect(run.seen.before.has).toBe(false);
    await fx.controller.switchTo(dir("b"));
    expect(hasWorkspaceFolder()).toBe(true);
    run.release();
    await run.running;
    expect(run.seen.after).toMatchObject({ has: false, found: undefined, root: path.resolve("/neutral") });
  });

  it("a worktree chat keeps its own root over its folder", async () => {
    const fx = await fixture(dir("a"));
    const tree = await fx.provider._store.create();
    await fx.provider._store.update(tree.id, { workspaceRoot: path.join(root, "worktree") });
    const run = await startRun(fx, tree.id);
    await fx.provider.activateFolder(dir("a"));
    run.release();
    await run.running;
    expect(run.seen.before.root).toBe(path.resolve(path.join(root, "worktree")));
    expect(run.seen.after!.root).toBe(path.resolve(path.join(root, "worktree")));
  });
});

describe("choosing No folder always starts a fresh chat", () => {
  /** The no-folder store holds a started chat as its last active one (what a restart or a previous visit leaves behind). */
  async function withStartedLooseChat() {
    const fx = await fixture(undefined);
    const loose = await fx.provider._store.create();
    await fx.provider._store.update(loose.id, { title: "Old loose chat", steps: [{ kind: "user", text: "hi" }] as any, turns: [{ role: "user", text: "hi" }] as any });
    await fx.provider._store.setActiveId(loose.id);
    return { ...fx, loose };
  }

  it("root cause: reactivating the no-folder store without newChat reopens its last started chat", async () => {
    const { provider, loose } = await withStartedLooseChat();
    await provider.activateFolder(undefined, {});
    expect(provider._activeId).toBe(loose.id);
  });

  it("newChat shows an empty composer, persists that, and leaves the old chat listed and untouched", async () => {
    const { provider, posted, loose, hub } = await withStartedLooseChat();
    posted.length = 0;
    await provider.activateFolder(undefined, { newChat: true });
    expect(provider._activeId).toBeUndefined();
    expect(hub.getActiveId()).toBeUndefined();
    expect(ofType(posted, "initialState")[0].activeId).toBeUndefined();
    expect(ofType(posted, "loadConversation")).toHaveLength(0);
    expect(hub.list({ archived: false }).map((item: any) => item.id)).toContain(loose.id);
    expect(hub.get(loose.id).title).toBe("Old loose chat");
  });

  it("coming from a real folder, the No folder switch with newChat opens an empty chat, never the old one", async () => {
    const fx = await fixture(dir("a"), [{ folder: undefined, titles: ["Loose"] }]);
    const looseId = fx.seeded.get(undefined)!.ids[0];
    await fx.hub.activate(undefined);
    await fx.hub.ensure(looseId);
    await fx.hub.setActiveId(looseId);
    await fx.controller.switchTo(dir("a"), {});
    await fx.controller.switchTo(null, { newChat: true });
    expect(fx.provider._activeId).toBeUndefined();
    expect(fx.hub.currentFolderId()).toBe("none");
  });

  it("the folder header action 'open' on No folder is a new chat there", async () => {
    const fx = await fixture(dir("a"), [{ folder: undefined, titles: ["Loose"] }]);
    const none = fx.hub.folders().find((folder: any) => folder.kind === "none");
    await fx.provider._folderAction(none.id, "open");
    expect(fx.controller.switchTo).toHaveBeenCalledWith(null, { newChat: true });
  });

  it("a send from the empty composer (convId null) creates a new chat and never appends to the old one", async () => {
    const { provider, loose, hub } = await withStartedLooseChat();
    await provider.activateFolder(undefined, { newChat: true });
    vi.mocked(runAgent).mockResolvedValueOnce(undefined);
    await provider._submitMessage({ convId: null, text: "brand new", requestId: "r-new" });
    await vi.waitFor(() => expect(runAgent).toHaveBeenCalled());
    expect(provider._activeId).not.toBe(loose.id);
    expect(hub.get(loose.id).steps).toHaveLength(1);
  });

  it("unsent Full access picked before leaving does not follow into the fresh chat", async () => {
    const { provider } = await withStartedLooseChat();
    provider._transient = { agentApproval: "allow" };
    await provider.activateFolder(undefined, { newChat: true });
    expect(provider._transient).toBeUndefined();
  });
});
