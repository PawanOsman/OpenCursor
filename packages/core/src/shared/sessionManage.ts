/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Contract of session management (SPEC6-sessions.md): the "No folder" label, renaming, and the order of sidebar groups and pinned
// chats. Pure types and tiny pure helpers, importable from core, ui and desktop (no Node, React or vscode).

/** The one label of the no-folder bucket everywhere (menus, headers, pills, tooltips). */
export const NO_FOLDER_LABEL = "No folder";

export const SESSION_TITLE_MAX = 120;

/**
 * Validates a user-typed session title. `undefined` = not a title at all (reject the message);
 * `""` = reset to the automatic title; otherwise the trimmed, whitespace-collapsed, control-free title (at most SESSION_TITLE_MAX).
 */
export function normalizeSessionTitle(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  // eslint-disable-next-line no-control-regex
  const text = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return text.length > SESSION_TITLE_MAX ? text.slice(0, SESSION_TITLE_MAX).trimEnd() : text;
}

/** Webview -> host: rename a session of any folder. An empty title resets to the automatic one. */
export interface RenameConversationMessage { type: "renameConversation"; id: string; title: string }
/** Webview -> host: the complete visible order of the pinned sessions after a drag or Move up/down. Ids not pinned are ignored. */
export interface ReorderPinnedMessage { type: "reorderPinned"; ids: string[] }
/** Webview -> host: the user's order of the folder groups (sidebar group keys `folder:<id>`). An empty list clears the manual order. */
export interface SetGroupOrderMessage { type: "setGroupOrder"; order: string[] }

/** Key of the group that always stays first and is never reordered. */
export const PINNED_GROUP_KEY = "pinned";
export const GROUP_ORDER_MAX = 500;

/** Group order from untrusted input: folder group keys only, de-duplicated, bounded. */
export function normalizeGroupOrder(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || item.length > 520 || !item.startsWith("folder:") || out.includes(item)) continue;
    out.push(item);
    if (out.length >= GROUP_ORDER_MAX) break;
  }
  return out;
}
