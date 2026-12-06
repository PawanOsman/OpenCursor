/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import type * as vscode from "@opencursor/host";
import type { ChatWorkspaceState } from "../shared/chatSession";
import { logError } from "../logging";

/** Open chat tabs and composer drafts that belong to the whole app, not to one folder (tabs can mix folders). */
export const GLOBAL_CHAT_UI_KEY = "ocursor.chatWorkspace.global.v1";
/** Set once the global state was seeded from the boot folder's per-folder tab state. */
export const CHAT_UI_MIGRATED_KEY = "ocursor.chatWorkspace.migrated";
/** Per-folder tab state (VS Code: ConversationStore keeps it with the workspace state). */
export const FOLDER_CHAT_UI_KEY = "ocursor.chatWorkspace.v1";
/** Composer drafts arrive per keystroke; storage only needs the settled text. */
export const CHAT_UI_WRITE_DELAY_MS = 250;

/**
 * The rules both tab/draft holders (ChatUiState and ConversationStore) share, so they cannot drift:
 * tabs are de-duplicated, "" (a not yet created chat) is always kept, and an id filter is optional.
 */
export function visibleTabs(openTabs: readonly string[] | undefined, isKnown?: (id: string) => boolean): string[] {
  return [...new Set(openTabs ?? [])].filter((id) => id === "" || !isKnown || isKnown(id));
}

/** The tabs and drafts with a deleted conversation removed. */
export function withoutConversation(state: ChatWorkspaceState, id: string): ChatWorkspaceState {
  const drafts = { ...state.drafts };
  delete drafts[id];
  return { openTabs: (state.openTabs ?? []).filter((tab) => tab !== id), drafts };
}

/**
 * Debounced, memento-backed tabs/drafts. The id filter is optional: until the cross-folder index is
 * complete a tab of a not-yet-listed folder must not be pruned.
 */
export class ChatUiState {
  private ui: ChatWorkspaceState;
  private timer?: ReturnType<typeof setTimeout>;
  private waiters: { resolve: () => void; reject: (error: unknown) => void }[] = [];
  private write: Promise<void> = Promise.resolve();

  constructor(private readonly memento: vscode.Memento, private readonly key = GLOBAL_CHAT_UI_KEY, seed?: ChatWorkspaceState) {
    const stored = memento.get<ChatWorkspaceState>(key);
    this.ui = stored ?? seed ?? { openTabs: [], drafts: {} };
    if (!stored && seed) void Promise.resolve(memento.update(key, seed)).catch((error) => logError("chatUi.seed", error));
  }

  get(isKnown?: (id: string) => boolean): ChatWorkspaceState {
    const tabs = visibleTabs(this.ui.openTabs, isKnown);
    return { openTabs: tabs, drafts: structuredClone(this.ui.drafts ?? {}) };
  }

  async set(patch: Partial<ChatWorkspaceState>, isKnown?: (id: string) => boolean): Promise<void> {
    const current = this.ui;
    this.ui = {
      openTabs: visibleTabs(current.openTabs, isKnown),
      drafts: current.drafts ?? {},
      ...structuredClone(patch),
    };
    const written = new Promise<void>((resolve, reject) => this.waiters.push({ resolve, reject }));
    this.timer ??= setTimeout(() => this.release(), CHAT_UI_WRITE_DELAY_MS);
    await written;
  }

  /** Drop a deleted conversation from the tabs and drafts. */
  async forget(id: string): Promise<void> {
    const hasDraft = this.ui.drafts && id in this.ui.drafts;
    if (!hasDraft && !this.ui.openTabs?.includes(id)) return;
    await this.set(withoutConversation(this.ui, id));
  }

  release(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const waiters = this.waiters.splice(0);
    if (!waiters.length) return this.write;
    const snapshot = this.ui;
    const written = this.write.catch(() => {}).then(() => this.memento.update(this.key, snapshot));
    this.write = written;
    written.then(
      () => { for (const waiter of waiters) waiter.resolve(); },
      (error) => { for (const waiter of waiters) waiter.reject(error); },
    );
    return written;
  }

  /** Barrier for every write submitted so far. Resolves false (after logging) when a write failed. */
  async flush(): Promise<boolean> {
    try { await this.release(); await this.write; return true; }
    catch (error) { logError("chatUi.flush", error, { key: this.key }); return false; }
  }
}
