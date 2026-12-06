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
import { ConversationHub } from "./conversationHub";
import { ConversationStore } from "./conversationStore";
import { FileMemento, createFakeBackend, seedFolder } from "./fakeFolderBackend";
import { FOLDER_META_KEY, SESSION_SIDECAR_FILE } from "./folderBackend";
import { NO_FOLDER_ID, comparableFolderPath } from "../shared/sessionFolders";

vi.mock("../logging", () => ({ logError: vi.fn(), getLog: () => ({ appendLine: vi.fn() }) }));

let root: string;
let hubs: ConversationHub[];
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "ocursor-hub-")); hubs = []; });
afterEach(() => { for (const hub of hubs) hub.dispose(); fs.rmSync(root, { recursive: true, force: true }); });

const dir = (name: string) => path.join(root, "projects", name);

async function makeHub(initial: string | undefined, known: string[] = []) {
  const backend = createFakeBackend(root, known);
  const handle = await backend.open(backend.keyFor(initial));
  const globalState = new FileMemento(path.join(root, "global-state.json"));
  const context = { globalState, workspaceState: handle.workspaceState, storageUri: { fsPath: handle.storageDir }, globalStorageUri: { fsPath: root } };
  const hub = new ConversationHub({ context: context as never, backend, initialFolder: initial });
  hubs.push(hub);
  return { hub, backend, globalState };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

describe("ConversationHub across folders", () => {
  it.each([false, true])("lists a session once when another folder only holds an index entry for it, and opens the folder that has the transcript (phantom sorts later: %s)", async (phantomLater) => {
    const backend0 = createFakeBackend(root);
    const [x, y] = [dir("x"), dir("y")];
    // Either order of the two namespaces: a plain "first owner" rule would pick the phantom in one of them.
    const [firstDir, secondDir] = backend0.keyFor(x) < backend0.keyFor(y) ? [x, y] : [y, x];
    const [phantomDir, realDir] = phantomLater ? [secondDir, firstDir] : [firstDir, secondDir];
    const phantom = await seedFolder(backend0, phantomDir, ["Phantom side"], { meta: true, sidecar: true });
    const real = await seedFolder(backend0, realDir, ["Real session"], { meta: true, sidecar: true });
    // A legacy list copied into the other folder: its sidecar names the session, but no transcript file is there.
    const entry = (id: string, title: string) => ({ id, title, createdAt: 1, updatedAt: 2 });
    const write = (seeded: { storageDir: string }, folder: string, sessions: unknown[]) =>
      fs.writeFileSync(path.join(seeded.storageDir, SESSION_SIDECAR_FILE), JSON.stringify({ version: 1, savedAt: Date.now() + 60_000, folder: { path: folder, name: path.basename(folder), lastOpenedAt: 5 }, sessions }));
    write(phantom, phantomDir, [entry(phantom.ids[0], "Phantom side"), entry(real.ids[0], "Real session")]);
    write(real, realDir, [entry(real.ids[0], "Real session")]);
    const { hub } = await makeHub(undefined);
    await hub.scan();
    const list = hub.list({ archived: false });
    expect(list.filter((item) => item.id === real.ids[0])).toHaveLength(1);
    expect(hub.folderOf(real.ids[0])).toMatchObject({ path: realDir });
    expect(hub.folders().reduce((total, folder) => total + folder.count, 0)).toBe(2);
  });

  it("lists every folder's sessions with their folder and routes actions to the owning store", async () => {
    const [a, b] = [dir("a"), dir("b")];
    const backend0 = createFakeBackend(root);
    const seededA = await seedFolder(backend0, a, ["A one", "A two"], { meta: true });
    const seededB = await seedFolder(backend0, b, ["B one"], { meta: true });
    const { hub } = await makeHub(a);
    await hub.scan();
    const list = hub.list({ archived: false });
    expect(list.map((item) => item.title).sort()).toEqual(["A one", "A two", "B one"]);
    const folders = hub.folders();
    expect(folders.map((f) => [f.name, f.count, f.current]).sort()).toEqual([["a", 2, true], ["b", 1, false]]);
    expect(new Set(list.map((item) => item.folderId)).size).toBe(2);
    expect(hub.folderOf(seededB.ids[0])).toMatchObject({ name: "b", path: b, current: false });
    expect(hub.isInCurrentFolder(seededA.ids[0])).toBe(true);
    expect(hub.isInCurrentFolder(seededB.ids[0])).toBe(false);

    // Renaming a session of the other folder mutates only that folder's store.
    await hub.update(seededB.ids[0], { title: "B renamed" });
    expect(hub.get(seededB.ids[0])?.title).toBe("B renamed");
    await hub.flush();
    const reopenedB = new ConversationStore({ globalState: { get: (_k: string, f?: unknown) => f, update: async () => {} }, workspaceState: new FileMemento(path.join(seededB.storageDir, "workspace-state.json")), storageUri: { fsPath: seededB.storageDir } } as never);
    expect(reopenedB.list().map((item) => item.title)).toEqual(["B renamed"]);
    expect(hub.list({ archived: false }).filter((item) => item.title.startsWith("A")).length).toBe(2);
  });

  it("creates new chats in the folder bound now, and switching keeps the other store alive", async () => {
    const [a, b] = [dir("a"), dir("b")];
    const { hub } = await makeHub(a);
    const inA = await hub.create();
    await hub.activate(b);
    expect(hub.currentFolderId()).toBe(comparableFolderPath(b, process.platform === "win32"));
    const inB = await hub.create();
    expect(hub.folderOf(inA.id)?.path).toBe(a);
    expect(hub.folderOf(inB.id)?.path).toBe(b);
    expect(hub.getActiveId()).toBe(inB.id);
    // A run that started in A keeps writing to A while B is bound.
    await hub.update(inA.id, { title: "still running in A" });
    expect(hub.folders().find((f) => f.path === a)?.lastActivityAt).toBeGreaterThan(0);
    await hub.activate(a);
    expect(hub.getActiveId()).toBe(inA.id);
    expect(hub.get(inA.id)?.title).toBe("still running in A");
    expect(hub.get(inB.id)?.title).toBe("New Chat");
  });

  it("writes the folder meta into the store and a sidecar for the new folder", async () => {
    const a = dir("a");
    const { hub, backend } = await makeHub(a);
    await hub.activate(a);
    await hub.create();
    await hub.flush();
    const state = JSON.parse(fs.readFileSync(path.join(root, "workspaces", backend.keyFor(a), "workspace-state.json"), "utf8"));
    expect(state[FOLDER_META_KEY]).toMatchObject({ path: a, name: "a" });
    const sidecar = JSON.parse(fs.readFileSync(path.join(root, "workspaces", backend.keyFor(a), SESSION_SIDECAR_FILE), "utf8"));
    expect(sidecar.folder.path).toBe(a);
    expect(sidecar.sessions).toHaveLength(1);
  });

  it.runIf(process.platform === "win32")("merges namespaces that differ only by path case into one folder", async () => {
    const backend0 = createFakeBackend(root);
    await seedFolder(backend0, "C:\\Work\\Proj", ["upper"], { meta: true });
    await seedFolder(backend0, "c:\\work\\proj", ["lower"], { meta: true });
    const { hub } = await makeHub("c:\\work\\proj");
    await hub.scan();
    const folders = hub.folders();
    expect(folders).toHaveLength(1);
    expect(folders[0]).toMatchObject({ count: 2, current: true });
    expect(new Set(hub.list().map((item) => item.folderId)).size).toBe(1);
  });

  it("places no-folder and unrecoverable stores in their own groups", async () => {
    const backend0 = createFakeBackend(root);
    await seedFolder(backend0, undefined, ["loose"]);
    const lost = await seedFolder(backend0, dir("lost"), ["orphan"]);
    const { hub } = await makeHub(dir("a"));
    await hub.scan();
    const folders = hub.folders();
    expect(folders.find((f) => f.id === NO_FOLDER_ID)).toMatchObject({ kind: "none", name: "No folder", count: 1 });
    expect(folders.find((f) => f.kind === "unknown")).toMatchObject({ name: `Unknown folder (${lost.key.slice(0, 4)})`, id: `unknown:${lost.key}` });
    expect(hub.unrunnableReason(lost.ids[0])).toMatch(/unknown/i);
    expect(hub.scopeFor(lost.ids[0])).toBeNull();
  });

  it("keeps working on a session whose store was not opened yet (rename, archive, fork, delete)", async () => {
    const backend0 = createFakeBackend(root);
    const b = await seedFolder(backend0, dir("b"), ["B one", "B two"], { meta: true });
    const { hub, backend } = await makeHub(dir("a"));
    await hub.scan();
    expect(backend.opens).not.toContain(b.key);
    // Metadata is available without opening anything.
    expect(hub.getMetadata(b.ids[0])).toMatchObject({ title: expect.stringMatching(/B (one|two)/) });
    expect(hub.get(b.ids[0])).toBeUndefined();
    await hub.update(b.ids[0], { archivedAt: Date.now() });
    expect(backend.opens).toContain(b.key);
    expect(hub.list({ archived: true }).map((item) => item.id)).toEqual([b.ids[0]]);
    const fork = await hub.fork(b.ids[1]);
    expect(hub.folderOf(fork.id)?.path).toBe(dir("b"));
    expect(hub.list({ archived: false }).filter((item) => item.folderId === hub.folderOf(fork.id)?.id)).toHaveLength(2);
    await hub.delete(b.ids[1]);
    expect(hub.has(b.ids[1])).toBe(false);
    expect(hub.get(fork.id)?.forkedFrom).toBe(b.ids[1]);
  });

  it("keeps pins and fork parents in the list and the sidecar, in any folder, across a restart", async () => {
    const backend0 = createFakeBackend(root);
    const b = await seedFolder(backend0, dir("b"), ["B one", "B two"], { meta: true });
    const { hub, backend } = await makeHub(dir("a"));
    await hub.scan();
    // Pinning a session of a folder that is not open (nothing opened yet) is routed to its store.
    await hub.update(b.ids[0], { pinnedAt: 4242 });
    const fork = await hub.fork(b.ids[1]);
    await settle();
    await hub.flush();
    let list = hub.list({ archived: false });
    expect(list.find((item) => item.id === b.ids[0])).toMatchObject({ pinnedAt: 4242 });
    expect(list.find((item) => item.id === b.ids[1])).not.toHaveProperty("pinnedAt");
    expect(list.find((item) => item.id === fork.id)).toMatchObject({ forkedFrom: b.ids[1], folderId: hub.folderOf(b.ids[1])?.id });
    expect(hub.search).toBeTypeOf("function");
    const sidecar = JSON.parse(fs.readFileSync(path.join(root, "workspaces", b.key, SESSION_SIDECAR_FILE), "utf8"));
    expect(sidecar.sessions.find((entry: { id: string }) => entry.id === b.ids[0])).toMatchObject({ pinnedAt: 4242 });
    expect(sidecar.sessions.find((entry: { id: string }) => entry.id === fork.id)).toMatchObject({ forkedFrom: b.ids[1] });
    // A new host (restart) reads them back from the sidecars without opening the folder.
    const second = await makeHub(dir("a"));
    await second.hub.scan();
    expect(second.backend.opens).not.toContain(b.key);
    list = second.hub.list({ archived: false });
    expect(list.find((item) => item.id === b.ids[0])).toMatchObject({ pinnedAt: 4242 });
    expect(list.find((item) => item.id === fork.id)).toMatchObject({ forkedFrom: b.ids[1] });
    expect(second.hub.getMetadata(b.ids[0])).toMatchObject({ pinnedAt: 4242 });
    // A title search keeps both fields.
    const found: Array<{ id: string; pinnedAt?: number }> = [];
    await second.hub.search("B one", { archived: false }, (items) => { found.splice(0, found.length, ...items); });
    expect(found.find((item) => item.id === b.ids[0])).toMatchObject({ pinnedAt: 4242 });
    expect(backend).toBeDefined();
  });

  it("keeps a typed title and the pinned order in the sidecar of a folder that is not open, and reports them to listeners", async () => {
    const backend0 = createFakeBackend(root);
    const b = await seedFolder(backend0, dir("b"), ["B one", "B two"], { meta: true });
    const { hub } = await makeHub(dir("a"));
    await hub.scan();
    const seen = vi.fn();
    hub.onDidChange(seen);
    await hub.update(b.ids[0], { pinnedAt: 10, pinOrder: 1 });
    await hub.update(b.ids[1], { pinnedAt: 20, pinOrder: 0 });
    await hub.update(b.ids[0], { title: "Renamed by me", titleSource: "user" });
    await settle();
    await hub.flush();
    expect(seen).toHaveBeenCalled();
    const sidecar = JSON.parse(fs.readFileSync(path.join(root, "workspaces", b.key, SESSION_SIDECAR_FILE), "utf8"));
    expect(sidecar.sessions.find((entry: { id: string }) => entry.id === b.ids[0])).toMatchObject({ title: "Renamed by me", pinOrder: 1 });
    expect(sidecar.sessions.find((entry: { id: string }) => entry.id === b.ids[1])).toMatchObject({ pinOrder: 0 });
    const second = await makeHub(dir("a"));
    await second.hub.scan();
    const list = second.hub.list({ archived: false });
    expect(list.find((item) => item.id === b.ids[0])).toMatchObject({ title: "Renamed by me", pinOrder: 1 });
    expect(second.hub.getMetadata(b.ids[1])).toMatchObject({ pinOrder: 0 });
  });

  it("fires one coalesced change for a burst of structural changes, and none for plain saves", async () => {
    const { hub } = await makeHub(dir("a"));
    const seen = vi.fn();
    hub.onDidChange(seen);
    const conversation = await hub.create();
    await hub.update(conversation.id, { title: "renamed" });
    await hub.update(conversation.id, { archivedAt: 5 });
    await settle();
    expect(seen).toHaveBeenCalledTimes(1);
    seen.mockClear();
    await hub.update(conversation.id, { usedTokens: 10 });
    await settle();
    expect(seen).not.toHaveBeenCalled();
    await hub.delete(conversation.id);
    await settle();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(hub.list()).toEqual([]);
  });

  it("keeps open tabs and drafts global: seeded once from the boot folder, mixed across folders, cleaned on delete", async () => {
    const a = dir("a");
    const backend0 = createFakeBackend(root);
    const seededA = await seedFolder(backend0, a, ["A"], { meta: true });
    const stateA = (await backend0.open(seededA.key)).workspaceState;
    await stateA.update("ocursor.chatWorkspace.v1", { openTabs: [seededA.ids[0], ""], drafts: { [seededA.ids[0]]: { text: "draft", attachments: [] } } });
    const first = await makeHub(a);
    expect(first.hub.getWorkspaceState().openTabs).toEqual([seededA.ids[0], ""]);
    await first.hub.activate(dir("b"));
    const inB = await first.hub.create();
    await first.hub.setWorkspaceState({ openTabs: [seededA.ids[0], inB.id] });
    await first.hub.flush();
    // The boot folder's own per-folder tabs are not consulted again: the global state is authoritative.
    await stateA.update("ocursor.chatWorkspace.v1", { openTabs: ["stale"], drafts: {} });
    first.hub.dispose();
    const second = await makeHub(dir("b"));
    expect(second.hub.getWorkspaceState().openTabs).toEqual([seededA.ids[0], inB.id]);
    await second.hub.scan();
    await second.hub.delete(inB.id);
    await second.hub.flush();
    expect(second.hub.getWorkspaceState().openTabs).toEqual([seededA.ids[0]]);
  });

  it("scopes work to the owning folder, to no folder, or to a worktree", async () => {
    const backend0 = createFakeBackend(root);
    const none = await seedFolder(backend0, undefined, ["loose"]);
    const b = await seedFolder(backend0, dir("b"), ["B"], { meta: true });
    const { hub } = await makeHub(dir("a"));
    await hub.scan();
    const inA = await hub.create();
    expect(hub.scopeFor(inA.id)).toBe(path.resolve(dir("a")));
    expect(hub.scopeFor(undefined)).toBe(path.resolve(dir("a")));
    expect(hub.scopeFor(b.ids[0])).toBe(path.resolve(dir("b")));
    expect(hub.scopeFor(none.ids[0])).toBeNull();
    await hub.update(inA.id, { workspaceRoot: "/worktree/x" });
    expect(hub.scopeFor(inA.id)).toBe("/worktree/x");
    await hub.activate(dir("b"));
    expect(hub.scopeFor(inA.id)).toBe("/worktree/x");
    expect(hub.storageDirFor(b.ids[0])).toBe(b.storageDir);
    expect(hub.storageDirFor(none.ids[0])).toBe(none.storageDir);
    expect(hub.knownRoots().sort()).toEqual([dir("a"), dir("b")].sort());
  });

  it("a folder that no longer exists is view-only", async () => {
    const backend0 = createFakeBackend(root);
    const gone = await seedFolder(backend0, dir("gone"), ["old"], { meta: true });
    const { hub } = await makeHub(dir("a"));
    await hub.scan();
    expect(hub.unrunnableReason(gone.ids[0])).toBeUndefined();
    hub.setExists(hub.folderOf(gone.ids[0])!.id, false);
    expect(hub.unrunnableReason(gone.ids[0])).toMatch(/no longer exists/);
    expect(hub.folders().find((f) => f.path === dir("gone"))?.exists).toBe(false);
    // Store-only operations still work.
    await hub.update(gone.ids[0], { title: "renamed anyway" });
    expect(hub.getMetadata(gone.ids[0])?.title).toBe("renamed anyway");
  });

  it("searches titles at once, then transcripts folder by folder, flagging partial results", async () => {
    const backend0 = createFakeBackend(root);
    const b = await seedFolder(backend0, dir("b"), ["plain title"], { meta: true });
    const { hub } = await makeHub(dir("a"));
    const inA = await hub.create();
    await hub.update(inA.id, { title: "Needle in a title" });
    await hub.scan();
    const calls: { ids: string[]; partial: boolean }[] = [];
    await hub.search("needle", { archived: false }, (list, partial) => calls.push({ ids: list.map((item) => item.id), partial }));
    expect(calls[0]).toEqual({ ids: [inA.id], partial: true });
    expect(calls.at(-1)).toEqual({ ids: [inA.id], partial: false });
    // The transcript text of the other folder's session ("hello plain title") is found too.
    const found: { ids: string[]; excerpt?: string }[] = [];
    await hub.search("hello plain", { archived: false }, (list) => found.push({ ids: list.map((item) => item.id), excerpt: list[0]?.excerpt }));
    expect(found.at(-1)!.ids).toEqual([b.ids[0]]);
    expect(found.at(-1)!.excerpt).toContain("hello plain title");
    // A cancelled search emits no final result.
    const cancelled: boolean[] = [];
    await hub.search("hello", { archived: false }, (_list, partial) => cancelled.push(partial), () => cancelled.length > 0);
    expect(cancelled.every((partial) => partial)).toBe(true);
  });

  it("shares the transcript budget between folders and reports when it ran out", async () => {
    const backend0 = createFakeBackend(root);
    await seedFolder(backend0, dir("big"), Array.from({ length: 300 }, (_, i) => `bulk ${i}`), { meta: true });
    const other = await seedFolder(backend0, dir("other"), ["zebra"], { meta: true });
    const { hub } = await makeHub(dir("big"));
    await hub.scan();
    const calls: { ids: string[]; partial: boolean; truncated?: { searched: number; total: number } }[] = [];
    await hub.search("hello zebra", { archived: false }, (list, partial, truncated) => calls.push({ ids: list.map((item) => item.id), partial, truncated }));
    expect(calls.at(-1)!.ids).toEqual([other.ids[0]]);
    expect(calls.at(-1)!.truncated).toMatchObject({ total: 301 });
    expect(calls.at(-1)!.truncated!.searched).toBeLessThan(301);
  }, 60_000);

  it("lists a conversation id that exists in two stores (copied data) once, under its first owner", async () => {
    const backend0 = createFakeBackend(root);
    const one = await seedFolder(backend0, dir("one"), ["original"], { meta: true });
    const two = await seedFolder(backend0, dir("two"), ["copy"], { meta: true });
    // Make store two hold the same id as store one.
    const stateFile = path.join(two.storageDir, "workspace-state.json");
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    state["ocursor.conversations"][0].id = one.ids[0];
    fs.writeFileSync(stateFile, JSON.stringify(state));
    fs.rmSync(path.join(two.storageDir, SESSION_SIDECAR_FILE), { force: true });
    const { hub } = await makeHub(dir("one"));
    await hub.scan();
    const listed = hub.list({ archived: false }).filter((item) => item.id === one.ids[0]);
    expect(listed).toHaveLength(1);
    expect(hub.folderOf(one.ids[0])?.path).toBe(dir("one"));
  });

  it("stays a plain passthrough over one store (VS Code)", async () => {
    const handle = new FileMemento(path.join(root, "ws.json"));
    const store = new ConversationStore({ globalState: { get: (_k: string, f?: unknown) => f, update: async () => {} }, workspaceState: handle } as never);
    const hub = new ConversationHub({ store });
    const created = await hub.create();
    await hub.update(created.id, { title: "t", workspaceRoot: "/tree" });
    expect(hub.list({ archived: false })).toEqual(store.list({ archived: false }));
    expect(hub.list({ archived: false })[0]).not.toHaveProperty("folderId");
    expect(hub.folders()).toEqual([]);
    expect(hub.foldersEnabled).toBe(false);
    expect(hub.scopeFor(created.id)).toBe("/tree");
    expect(hub.scopeFor(undefined)).toBeUndefined();
    expect(hub.storageDirFor(created.id)).toBeUndefined();
    expect(hub.isInCurrentFolder(created.id)).toBe(true);
    expect(hub.unrunnableReason(created.id)).toBeUndefined();
    expect(await hub.ensure(created.id)).toBe(true);
    await hub.setWorkspaceState({ openTabs: [created.id] });
    expect(store.getWorkspaceState().openTabs).toEqual([created.id]);
    await hub.delete(created.id);
    expect(store.list()).toEqual([]);
  });
});
