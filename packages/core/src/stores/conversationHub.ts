/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { isRemoteRef, parseRemoteRef, remoteDisplay } from "../remote/ref";
import { getRemoteRuntime } from "../remote/runtime";
import type * as vscode from "@opencursor/host";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { ConversationStore, type Conversation } from "./conversationStore";
import { ChatUiState, CHAT_UI_MIGRATED_KEY, GLOBAL_CHAT_UI_KEY } from "./chatUiState";
import { SessionIndex, type IndexedFolder } from "./sessionIndex";
import { logError } from "../logging";
import type { ChatWorkspaceState, QueuedMessage } from "../shared/chatSession";
import { NO_FOLDER_ID, comparableFolderPath, folderDisplayName, type SearchTruncation, type SessionFolder, type SessionListItem } from "../shared/sessionFolders";
import type { FolderBackend, FolderMeta, SessionSidecarEntry } from "./folderBackend";

type ConversationPatch = Parameters<ConversationStore["update"]>[1];
type ConversationMetadata = NonNullable<ReturnType<ConversationStore["getMetadata"]>>;

/** `{ store }` keeps the VS Code extension's single workspace-scoped store (pure passthrough). */
export type ConversationHubOptions =
  | { store: ConversationStore }
  | { context: vscode.ExtensionContext; backend: FolderBackend; initialFolder?: string };

interface OpenStore { key: string; store: ConversationStore; storageDir: string; dispose(): void; ids: Set<string>; signature: string }
interface ScannedSlice { key: string; entries: SessionSidecarEntry[] }

/** Search stops after this many transcripts or this long: title matches are instant, transcript matches are best effort. */
const SEARCH_BODY_BUDGET = 250;
const SEARCH_TIME_BUDGET_MS = 2000;
/** Smallest slice of one folder searched per round-robin pass. */
const SEARCH_MIN_PASS = 10;
const CHANGE_COALESCE_MS = 50;
/** Updates that only move `updatedAt` (every streaming save) rewrite the sidecar rarely. */
const LAZY_SIDECAR_MS = 5000;

const emptyMemento = (): vscode.Memento => ({ keys: () => [], get: (_key: string, fallback?: unknown) => fallback, update: async () => {} }) as unknown as vscode.Memento;
/** A list row built from a sidecar entry (no transcript read). */
const listItemOf = (e: SessionSidecarEntry, folderId: string): SessionListItem => ({
  id: e.id, title: e.title, updatedAt: e.updatedAt, ...(e.archivedAt ? { archivedAt: e.archivedAt } : {}),
  ...(e.forkedFrom ? { forkedFrom: e.forkedFrom } : {}), ...(e.pinnedAt ? { pinnedAt: e.pinnedAt } : {}), ...(typeof e.pinOrder === "number" ? { pinOrder: e.pinOrder } : {}), folderId,
});
const macrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Routes every conversation action to the folder store that owns it, and lists the sessions of all folders.
 * With `{ store }` it is an exact passthrough (VS Code), so the sidebar provider has one code path.
 */
/** Folder group label: base name for local folders, user@host:/path for SSH workspaces. */
function folderLabel(folder: string): string {
  return isRemoteRef(folder) ? remoteDisplay(folder, getRemoteRuntime()?.labelSnapshot() ?? []) : folderDisplayName(folder);
}

export class ConversationHub {
  private readonly single?: ConversationStore;
  private readonly context?: vscode.ExtensionContext;
  private readonly backend?: FolderBackend;
  private readonly index?: SessionIndex;
  private readonly ui?: ChatUiState;
  private readonly win = process.platform === "win32";
  private readonly opened = new Map<string, OpenStore>();
  private readonly opening = new Map<string, Promise<OpenStore>>();
  private readonly recovered = new Map<string, Promise<void>>();
  private readonly scanned = new Map<string, ScannedSlice>();
  private readonly metaByKey = new Map<string, FolderMeta | null>();
  private readonly owner = new Map<string, string>();
  private readonly existsById = new Map<string, boolean>();
  private readonly listeners = new Set<() => void>();
  private activeKey?: string;
  private scanDone = false;
  private scanning?: Promise<void>;
  /** Store key -> ids hidden because another folder already owns them. */
  private readonly shadowed = new Map<string, Set<string>>();
  private emitTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;

  constructor(options: ConversationHubOptions) {
    if ("store" in options) { this.single = options.store; return; }
    const { context, backend, initialFolder } = options;
    this.context = context;
    this.backend = backend;
    this.index = new SessionIndex(backend);
    const key = backend.keyFor(initialFolder);
    // The boot folder's store opens synchronously, as before, so the first paint is immediate.
    const entry = this.register(key, new ConversationStore(this.contextFor(context.workspaceState, context.storageUri?.fsPath ?? path.join(backend.workspacesDir, key), context.globalState)), context.storageUri?.fsPath ?? path.join(backend.workspacesDir, key));
    this.activeKey = key;
    this.metaByKey.set(key, this.metaFor(initialFolder));
    const migrated = context.globalState.get<boolean>(CHAT_UI_MIGRATED_KEY);
    this.ui = new ChatUiState(context.globalState, GLOBAL_CHAT_UI_KEY, migrated ? undefined : entry.store.getWorkspaceState());
    if (!migrated) void Promise.resolve(context.globalState.update(CHAT_UI_MIGRATED_KEY, true)).catch((error) => logError("hub.migrate", error));
    void entry.store.setFolderMeta(this.metaByKey.get(key)!).catch((error) => logError("hub.meta", error));
  }

  /** True when sessions of several folders are listed (the desktop app). */
  get foldersEnabled(): boolean { return !this.single; }

  // ---------------------------------------------------------------- opening stores

  private metaFor(folder: string | undefined): FolderMeta {
    return { path: folder ?? null, name: folderDisplayName(folder), lastOpenedAt: Date.now() };
  }

  private contextFor(workspaceState: vscode.Memento, storageDir: string, globalState: vscode.Memento): vscode.ExtensionContext {
    const uri = { scheme: "file", fsPath: storageDir, path: storageDir.replace(/\\/g, "/"), toString: () => storageDir };
    return { ...this.context, workspaceState, globalState, storageUri: uri, storagePath: storageDir } as unknown as vscode.ExtensionContext;
  }

  private register(key: string, store: ConversationStore, storageDir: string): OpenStore {
    const entry: OpenStore = { key, store, storageDir, dispose: () => {}, ids: new Set(), signature: "" };
    const subscription = store.onDidChange(() => this.onStoreChanged(entry));
    entry.dispose = () => subscription.dispose();
    this.opened.set(key, entry);
    this.syncOwners(entry);
    entry.signature = this.signatureOf(entry);
    return entry;
  }

  /** Opens (once) the store of a namespace and recovers its interrupted runs. */
  private open(key: string): Promise<OpenStore> {
    const existing = this.opened.get(key);
    if (existing) return this.recoverOnce(existing);
    let pending = this.opening.get(key);
    if (!pending) {
      pending = (async () => {
        const handle = await this.backend!.open(key);
        const raced = this.opened.get(key);
        if (raced) return raced;
        const entry = this.register(key, new ConversationStore(this.contextFor(handle.workspaceState, handle.storageDir, emptyMemento())), handle.storageDir);
        const stored = entry.store.getFolderMeta();
        if (stored) this.metaByKey.set(key, stored);
        return entry;
      })().finally(() => { this.opening.delete(key); });
      this.opening.set(key, pending);
    }
    return pending.then((entry) => this.recoverOnce(entry));
  }

  private recoverOnce(entry: OpenStore): Promise<OpenStore> {
    let recovery = this.recovered.get(entry.key);
    if (!recovery) { recovery = entry.store.recoverInterruptedRuns(); this.recovered.set(entry.key, recovery); }
    return recovery.then(() => entry, (error) => { logError("hub.recover", error, { key: entry.key }); return entry; });
  }

  /** Recovery of the folder bound now (awaited before the first state is sent). */
  recoverInterruptedRuns(): Promise<void> {
    if (this.single) return this.single.recoverInterruptedRuns();
    const entry = this.opened.get(this.activeKey!)!;
    let recovery = this.recovered.get(entry.key);
    if (!recovery) { recovery = entry.store.recoverInterruptedRuns(); this.recovered.set(entry.key, recovery); }
    return recovery;
  }

  /** Binds the hub to a folder (undefined = no folder): new chats go there, its last active chat is its active chat. */
  async activate(folder: string | undefined): Promise<void> {
    if (this.single) return;
    const key = this.backend!.keyFor(folder);
    const entry = await this.open(key);
    const meta = this.metaFor(folder);
    this.metaByKey.set(key, meta);
    this.activeKey = key;
    await entry.store.setFolderMeta(meta).catch((error) => logError("hub.meta", error, { key }));
    this.index!.scheduleSidecar(key, meta, entry.store.listIndexEntries());
    this.emitChange();
  }

  // ---------------------------------------------------------------- cross-folder index

  /** Reads every folder's sidecar (no transcripts). The result is merged under live stores. */
  scan(): Promise<void> {
    if (this.single) return Promise.resolve();
    this.scanning ??= (async () => {
      const found = await this.index!.scan();
      for (const folder of found) this.adoptScanned(folder);
      this.scanDone = true;
      this.emitChange();
    })().catch((error) => { logError("hub.scan", error); this.scanDone = true; });
    return this.scanning;
  }

  private adoptScanned(folder: IndexedFolder): void {
    this.scanned.set(folder.key, { key: folder.key, entries: folder.sessions });
    if (!this.metaByKey.get(folder.key)) this.metaByKey.set(folder.key, folder.folder);
    if (!this.opened.has(folder.key)) for (const session of folder.sessions) {
      const prior = this.owner.get(session.id);
      if (!prior) this.owner.set(session.id, folder.key);
      else if (prior !== folder.key) this.settleDuplicate(session.id, prior, folder.key);
    }
  }

  /** Whether a folder's namespace really holds the transcript of a session (false = only an index entry, e.g. a legacy list copied into every folder). */
  private hasTranscript(key: string, id: string): boolean | undefined {
    const live = this.opened.get(key)?.store;
    if (live && !live.isUnloaded(id) && (live.peek(id)?.turns?.length ?? 0) > 0) return true;
    const dir = this.backend?.workspacesDir;
    if (!dir) return undefined;
    try { return existsSync(path.join(dir, key, "conversations", `${createHash("sha256").update(id).digest("hex").slice(0, 32)}.json`)); } catch { return undefined; }
  }

  /**
   * Two folders list the same session id. The one that holds the transcript owns it; the other's entry is a phantom (it would open
   * as an empty chat) and is hidden. With no difference between them the first owner keeps it.
   */
  private settleDuplicate(id: string, prior: string, next: string): void {
    if (this.hasTranscript(next, id) === true && this.hasTranscript(prior, id) === false) {
      this.owner.set(id, next);
      this.shadowed.get(next)?.delete(id);
      this.shadow(prior, id);
    } else this.shadow(next, id);
  }

  /** Conversation ids are random; a duplicate only comes from copied or merged data. The first owner keeps the id, the copy is hidden. */
  private shadow(key: string, id: string): void {
    let ids = this.shadowed.get(key);
    if (!ids) this.shadowed.set(key, ids = new Set());
    if (ids.has(id)) return;
    ids.add(id);
    logError("hub.duplicate-id", new Error("Duplicate conversation id across folders; the later copy is hidden."), { id, key });
  }

  get indexed(): boolean { return this.single ? true : this.scanDone; }

  private entriesOf(key: string): SessionSidecarEntry[] {
    const entries = this.opened.get(key)?.store.listIndexEntries() ?? this.scanned.get(key)?.entries ?? [];
    const hidden = this.shadowed.get(key);
    return hidden?.size ? entries.filter((e) => !hidden.has(e.id)) : entries;
  }
  private keys(): string[] {
    const keys = new Set<string>([...this.opened.keys(), ...this.scanned.keys()]);
    return [...keys];
  }

  private signatureOf(entry: OpenStore): string {
    return entry.store.listIndexEntries().map((e) => `${e.id}\u0001${e.title}\u0001${e.archivedAt ?? ""}${e.pinnedAt ?? ""}${e.pinOrder ?? ""}`).join("\u0002");
  }

  private syncOwners(entry: OpenStore): void {
    const now = new Set(entry.store.listIndexEntries().map((e) => e.id));
    for (const id of entry.ids) if (!now.has(id) && this.owner.get(id) === entry.key) this.owner.delete(id);
    for (const id of now) {
      const prior = this.owner.get(id);
      if (prior && prior !== entry.key) { this.settleDuplicate(id, prior, entry.key); if (this.owner.get(id) !== entry.key) continue; }
      this.shadowed.get(entry.key)?.delete(id);
      this.owner.set(id, entry.key);
    }
    entry.ids = now;
  }

  private onStoreChanged(entry: OpenStore): void {
    if (this.disposed) return;
    this.syncOwners(entry);
    const signature = this.signatureOf(entry);
    const structural = signature !== entry.signature;
    entry.signature = signature;
    this.index?.scheduleSidecar(entry.key, this.metaByKey.get(entry.key) ?? null, entry.store.listIndexEntries(), structural ? undefined : LAZY_SIDECAR_MS);
    if (structural) this.emitChange();
  }

  /** Listeners run (coalesced) when the set of sessions, a title or an archive flag changes. */
  onDidChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }

  private emitChange(): void {
    if (this.emitTimer || this.disposed) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = undefined;
      for (const listener of [...this.listeners]) {
        try { listener(); } catch (error) { logError("hub.listener", error); }
      }
    }, CHANGE_COALESCE_MS);
  }

  // ---------------------------------------------------------------- folders

  private groupId(meta: FolderMeta | null | undefined, key: string): string {
    if (!meta) return `unknown:${key}`;
    return meta.path === null ? NO_FOLDER_ID : comparableFolderPath(meta.path, this.win);
  }

  /** Group id of the folder owning a store key. */
  private idOfKey(key: string): string { return this.groupId(this.metaByKey.get(key), key); }

  /** Every folder with sessions (plus the bound one), as the sidebar groups them. */
  folders(): SessionFolder[] {
    if (this.single) return [];
    const groups = new Map<string, SessionFolder & { openedAt: number }>();
    // Spellings of a folder whose namespace holds no session any more still decide the group's label,
    // so deleting the last session of one spelling does not rename the group.
    const spellings: { id: string; path: string; openedAt: number }[] = [];
    for (const key of this.keys()) {
      const entries = this.entriesOf(key);
      const meta = this.metaByKey.get(key);
      const current = key === this.activeKey;
      if (!entries.length && !current) {
        if (meta?.path) spellings.push({ id: this.groupId(meta, key), path: meta.path, openedAt: meta.lastOpenedAt ?? 0 });
        continue;
      }
      const id = this.groupId(meta, key);
      const last = entries.reduce((latest, e) => Math.max(latest, e.updatedAt), 0);
      const count = entries.filter((e) => !e.archivedAt).length;
      const existing = groups.get(id);
      const openedAt = meta?.lastOpenedAt ?? 0;
      if (existing) {
        existing.count += count;
        existing.lastActivityAt = Math.max(existing.lastActivityAt, last);
        existing.current ||= current;
        if (meta?.path && (current || (!existing.current && openedAt >= existing.openedAt))) { existing.path = meta.path; existing.name = folderLabel(meta.path); existing.openedAt = openedAt; }
        continue;
      }
      const kind = !meta ? "unknown" : meta.path === null ? "none" : isRemoteRef(meta.path) ? "remote" : "folder";
      const remoteParts = kind === "remote" ? parseRemoteRef(meta!.path!) : undefined;
      groups.set(id, {
        id, kind, ...(meta?.path ? { path: meta.path } : {}), ...(remoteParts ? { remote: remoteParts } : {}), name: kind === "unknown" ? `Unknown folder (${key.slice(0, 4)})` : kind === "none" ? "No folder" : folderLabel(meta!.path!),
        current, ...(this.existsById.has(id) ? { exists: this.existsById.get(id) } : {}), count, lastActivityAt: last, openedAt,
      });
    }
    for (const spelling of spellings) {
      const group = groups.get(spelling.id);
      if (group && !group.current && spelling.openedAt > group.openedAt) { group.path = spelling.path; group.name = folderLabel(spelling.path); group.openedAt = spelling.openedAt; }
    }
    return [...groups.values()].map(({ openedAt: _openedAt, ...folder }) => folder);
  }

  /** The folder (group) bound now. */
  currentFolderId(): string | undefined {
    return this.single || !this.activeKey ? undefined : this.idOfKey(this.activeKey);
  }

  folderOf(conversationId: string): SessionFolder | undefined {
    if (this.single) return undefined;
    const key = this.owner.get(conversationId);
    if (!key) return undefined;
    const id = this.idOfKey(key);
    return this.folders().find((folder) => folder.id === id);
  }

  /** Whether a conversation lives in the folder bound now (same group counts: spelling aliases). */
  isInCurrentFolder(conversationId: string): boolean {
    if (this.single) return true;
    const key = this.owner.get(conversationId);
    return !key || key === this.activeKey || this.idOfKey(key) === this.currentFolderId();
  }

  /** Existence of a folder path as reported by the host (undefined = unknown). */
  setExists(folderId: string, exists: boolean): boolean {
    const changed = this.existsById.get(folderId) !== exists;
    this.existsById.set(folderId, exists);
    return changed;
  }

  /** Why a session cannot run, else undefined. A session whose folder is gone or unknown is view-only. */
  unrunnableReason(conversationId: string): string | undefined {
    if (this.single) return undefined;
    const key = this.owner.get(conversationId);
    if (!key || this.opened.get(key)?.store.getMetadata(conversationId)?.workspaceRoot) return undefined;
    const meta = this.metaByKey.get(key);
    if (!meta) return "This session's folder is unknown, so it can be read but not run.";
    if (meta.path !== null && this.existsById.get(this.idOfKey(key)) === false) return "This folder no longer exists, so its sessions can be read but not run.";
    return undefined;
  }

  // ---------------------------------------------------------------- binding of a conversation to its folder

  private activeEntry(): OpenStore { return this.opened.get(this.activeKey!)!; }

  private storeFor(id: string | undefined): ConversationStore | undefined {
    if (this.single) return this.single;
    if (!id) return this.activeEntry().store;
    const key = this.owner.get(id);
    return (key ? this.opened.get(key) : undefined)?.store ?? (this.activeEntry().store.has(id) ? this.activeEntry().store : undefined);
  }

  /** Opens the store that owns a conversation (async: its folder may not be loaded yet). */
  /** ensure(), and the transcript is read without blocking the host (for callers about to show or edit it). */
  async ensureLoaded(id: string): Promise<boolean> {
    if (!(await this.ensure(id))) return false;
    await this.storeFor(id)?.preload(id);
    return true;
  }

  async ensure(id: string): Promise<boolean> {
    if (this.single) return this.single.has(id);
    if (this.storeFor(id)) return true;
    const key = this.owner.get(id);
    if (!key) return false;
    try { await this.open(key); } catch (error) { logError("hub.open", error, { key }); return false; }
    return true;
  }

  /**
   * The workspace root a conversation's work must run in: its own (worktree) root, else the folder that owns
   * it. `null` = a chat without a folder (must not inherit the opened folder). `undefined` = inherit (VS Code).
   */
  scopeFor(id: string | undefined | null): string | null | undefined {
    if (this.single) return id ? this.single.getMetadata(id)?.workspaceRoot : undefined;
    const own = id ? this.storeFor(id)?.getMetadata(id)?.workspaceRoot : undefined;
    if (own) return own;
    const key = (id ? this.owner.get(id) : undefined) ?? this.activeKey;
    const meta = key ? this.metaByKey.get(key) : undefined;
    return meta?.path ? (isRemoteRef(meta.path) ? meta.path : path.resolve(meta.path)) : null;
  }

  /** `<data>/workspaces/<key>` of the store owning a conversation (run journals live there). */
  storageDirFor(id: string | undefined): string | undefined {
    if (this.single) return undefined;
    const key = (id ? this.owner.get(id) : undefined) ?? this.activeKey;
    return key ? this.opened.get(key)?.storageDir ?? (this.backend ? path.join(this.backend.workspacesDir, key) : undefined) : undefined;
  }

  /** Roots the chat may open files from, besides the host's own folders: every opened folder and worktree. */
  knownRoots(): string[] {
    if (this.single) return [];
    const roots = new Set<string>();
    for (const key of this.opened.keys()) { const folder = this.metaByKey.get(key)?.path; if (folder) roots.add(folder); }
    return [...roots];
  }

  // ---------------------------------------------------------------- store surface (routed by conversation id)

  list(options: { archived?: boolean; query?: string; ids?: ReadonlySet<string> } = {}): SessionListItem[] {
    if (this.single) return this.single.list(options);
    const query = options.query?.trim().toLocaleLowerCase();
    const out: SessionListItem[] = [];
    for (const key of this.keys()) {
      const folderId = this.idOfKey(key);
      const entry = this.opened.get(key);
      if (entry) {
        // A live store lists its sessions itself, so the copies hidden as duplicates of another folder's are dropped here too.
        const hidden = this.shadowed.get(key);
        for (const item of entry.store.list(options)) if (!hidden?.has(item.id)) out.push({ ...item, folderId });
        continue;
      }
      for (const e of this.entriesOf(key)) {
        if (options.archived !== undefined && !!e.archivedAt !== options.archived) continue;
        if (query && !e.title.toLocaleLowerCase().includes(query)) continue;
        out.push(listItemOf(e, folderId));
      }
    }
    // One row per session id, whatever went wrong upstream: the owning folder's copy wins, then the first one seen.
    const seen = new Map<string, SessionListItem>();
    for (const item of out) {
      const prior = seen.get(item.id);
      if (!prior || (this.owner.get(item.id) !== undefined && this.idOfKey(this.owner.get(item.id)!) === item.folderId && prior.folderId !== item.folderId)) seen.set(item.id, item);
    }
    return [...seen.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /**
   * Search across all folders. Title matches are emitted at once; transcript matches follow folder by folder
   * (each in its own macrotask, within a small budget shared fairly between folders, newest sessions first).
   * `emit(list, partial, truncated)` is called repeatedly; `truncated` is set on the final call when the budget
   * stopped the scan before every transcript was searched.
   */
  async search(query: string, options: { archived?: boolean }, emit: (list: SessionListItem[], partial: boolean, truncated?: SearchTruncation) => void, cancelled: () => boolean = () => false): Promise<void> {
    const text = query.trim();
    if (this.single || !text) { emit(this.list({ archived: options.archived, query: text }), false); return; }
    const found = new Map<string, SessionListItem>();
    const publish = (partial: boolean, truncated?: SearchTruncation) => emit([...found.values()].sort((a, b) => b.updatedAt - a.updatedAt), partial, truncated);
    const lowered = text.toLocaleLowerCase();
    for (const key of this.keys()) {
      const folderId = this.idOfKey(key);
      for (const e of this.entriesOf(key)) {
        if (options.archived !== undefined && !!e.archivedAt !== options.archived) continue;
        if (e.title.toLocaleLowerCase().includes(lowered)) found.set(e.id, listItemOf(e, folderId));
      }
    }
    publish(true);
    let budget = SEARCH_BODY_BUDGET;
    const deadline = Date.now() + SEARCH_TIME_BUDGET_MS;
    const order = this.keys().sort((a, b) => (a === this.activeKey ? -1 : b === this.activeKey ? 1 : this.lastActivity(b) - this.lastActivity(a)));
    const queues = order.map((key) => ({
      key, position: 0,
      entries: this.entriesOf(key).filter((e) => options.archived === undefined || !!e.archivedAt === options.archived).sort((a, b) => b.updatedAt - a.updatedAt),
    })).filter((queue) => queue.entries.length > 0);
    const total = queues.reduce((sum, queue) => sum + queue.entries.length, 0);
    // Round-robin passes: one big folder must not use the whole budget before the others get a turn.
    const perPass = Math.max(SEARCH_MIN_PASS, Math.ceil(SEARCH_BODY_BUDGET / Math.max(1, queues.length)));
    let searched = 0;
    passes: while (budget > 0 && queues.some((queue) => queue.position < queue.entries.length)) {
      for (const queue of queues) {
        if (cancelled() || budget <= 0 || Date.now() > deadline) break passes;
        if (queue.position >= queue.entries.length) continue;
        await macrotask();
        if (cancelled()) return;
        const slice = queue.entries.slice(queue.position, queue.position + Math.min(perPass, budget));
        let entry: OpenStore;
        try { entry = await this.open(queue.key); } catch (error) { logError("hub.search-open", error, { key: queue.key }); queue.position = queue.entries.length; continue; }
        queue.position += slice.length;
        budget -= slice.length;
        searched += slice.length;
        const folderId = this.idOfKey(queue.key);
        for (const item of entry.store.list({ archived: options.archived, query: text, ids: new Set(slice.map((e) => e.id)) })) found.set(item.id, { ...item, folderId });
        publish(true);
      }
    }
    if (!cancelled()) publish(false, searched < total ? { searched, total } : undefined);
  }

  private lastActivity(key: string): number {
    return this.entriesOf(key).reduce((latest, e) => Math.max(latest, e.updatedAt), 0);
  }

  has(id: string): boolean {
    if (this.single) return this.single.has(id);
    return !!this.storeFor(id)?.has(id) || this.owner.has(id);
  }

  get(id: string): Conversation | undefined {
    return this.storeFor(id)?.get(id);
  }

  /** The stored conversation without copying it: read-only, do not keep it. See ConversationStore.peek. */
  peek(id: string): Readonly<Conversation> | undefined {
    return this.storeFor(id)?.peek(id);
  }

  getMetadata(id: string): ConversationMetadata | undefined {
    const store = this.storeFor(id);
    if (store) return store.getMetadata(id);
    const key = this.owner.get(id);
    const entry = key ? this.scanned.get(key)?.entries.find((e) => e.id === id) : undefined;
    return entry ? ({ id: entry.id, title: entry.title, createdAt: entry.createdAt, updatedAt: entry.updatedAt, ...(entry.archivedAt ? { archivedAt: entry.archivedAt } : {}), ...(entry.forkedFrom ? { forkedFrom: entry.forkedFrom } : {}), ...(entry.pinnedAt ? { pinnedAt: entry.pinnedAt } : {}), ...(typeof entry.pinOrder === "number" ? { pinOrder: entry.pinOrder } : {}) } as ConversationMetadata) : undefined;
  }

  /** Metadata of the opened stores (queues, goals, steering feed the workflow state of every live conversation). */
  listMetadata(): ConversationMetadata[] {
    if (this.single) return this.single.listMetadata();
    const active = this.activeKey ? this.opened.get(this.activeKey) : undefined;
    return [...(active ? [active] : []), ...[...this.opened.values()].filter((entry) => entry !== active)].flatMap((entry) => entry.store.listMetadata());
  }

  getActiveId(): string | undefined {
    return this.single ? this.single.getActiveId() : this.activeEntry().store.getActiveId();
  }

  async setActiveId(id: string | undefined): Promise<void> {
    if (this.single) return this.single.setActiveId(id);
    // A session shown from another folder (view-only) is remembered by its own folder.
    const store = (id ? this.storeFor(id) : undefined) ?? this.activeEntry().store;
    await store.setActiveId(id);
  }

  create(personaId?: string): Promise<Conversation> {
    return (this.single ?? this.activeEntry().store).create(personaId);
  }

  update(id: string, patch: ConversationPatch): Promise<void> {
    const store = this.storeFor(id);
    // A transcript that is only on disk is read without blocking the host, then saved over.
    if (store) return store.isUnloaded(id) && ["turns", "steps", "contextState", "runEvents", "archivedAt"].some((key) => key in patch) ? store.preload(id).then(() => store.update(id, patch)) : store.update(id, patch);
    return this.ensure(id).then((found) => found ? this.storeFor(id)?.update(id, patch) : undefined);
  }

  async delete(id: string): Promise<void> {
    if (!this.single) await this.ensure(id);
    const store = this.storeFor(id);
    if (!store) return;
    await store.delete(id);
    await this.ui?.forget(id).catch((error) => logError("hub.forget", error));
    this.owner.delete(id);
  }

  async fork(id: string): Promise<Conversation> {
    if (!this.single) await this.ensure(id);
    const store = this.storeFor(id);
    if (!store) throw new Error("Conversation no longer exists.");
    return store.fork(id);
  }

  async enqueue(id: string, message: QueuedMessage): Promise<boolean> {
    if (!this.single) await this.ensure(id);
    const store = this.storeFor(id);
    if (!store) throw new Error("Conversation no longer exists.");
    return store.enqueue(id, message);
  }

  async updateQueue(id: string, transform: (queue: QueuedMessage[]) => QueuedMessage[]): Promise<void> {
    if (!this.single) await this.ensure(id);
    await this.storeFor(id)?.updateQueue(id, transform);
  }

  async appendRunEvent(id: string, event: { runId: string; type: string; at: number; data?: unknown }): Promise<void> {
    if (!this.single) await this.ensure(id);
    await this.storeFor(id)?.appendRunEvent(id, event);
  }

  // ---------------------------------------------------------------- tabs and drafts

  getWorkspaceState(): ChatWorkspaceState {
    return this.ui ? this.ui.get() : this.single!.getWorkspaceState();
  }

  async setWorkspaceState(patch: Partial<ChatWorkspaceState>): Promise<void> {
    if (!this.ui) return this.single!.setWorkspaceState(patch);
    // Prune dead tabs only once every folder's sessions are known.
    await this.ui.set(patch, this.scanDone ? (id) => this.owner.has(id) : undefined);
  }

  // ---------------------------------------------------------------- lifecycle

  async flush(): Promise<void> {
    if (this.single) return this.single.flush();
    await Promise.all([...[...this.opened.values()].map((entry) => entry.store.flush()), this.ui?.flush()]);
    await this.index?.flush();
  }

  dispose(): void {
    this.disposed = true;
    if (this.emitTimer) clearTimeout(this.emitTimer);
    for (const entry of this.opened.values()) entry.dispose();
    this.listeners.clear();
  }
}
