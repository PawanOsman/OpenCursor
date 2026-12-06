/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// CONTRACT (SPEC4.md): the cross-folder session wire types shared by core (producer), the desktop
// app (WorkspaceController) and the UI (consumer). Pure types and tiny pure helpers only: this file
// is imported by the webview bundle, so it must not import node modules or the host.

/** Group id of the "no folder" chats. Real folders use `comparableFolderPath()`; unrecoverable legacy stores use `unknown:<storeKey>`. */
export const NO_FOLDER_ID = "none";

export type FolderKind = "folder" | "none" | "unknown" | "remote";

/** One folder (or the no-folder bucket) that owns sessions. Sent beside the session list, never repeated per row. */
export interface SessionFolder {
  /** Stable group id; sessions reference it through `folderId`. */
  id: string;
  kind: FolderKind;
  /** Absolute path as last opened; undefined for `none` and `unknown`. For a `remote` folder: the `ssh://<hostId>/<path>` reference. */
  path?: string;
  /** Set for `remote` folders (SSH workspaces): the host id and the posix path on that host. */
  remote?: { hostId: string; path: string };
  /** Display name: the folder's base name, "No folder", or "Unknown folder". */
  name: string;
  /** The folder the app is currently bound to. */
  current: boolean;
  /** false when the path no longer exists (deleted, unplugged drive). Undefined = not checked yet. */
  exists?: boolean;
  /** Number of non-archived sessions (cheap to compute; used by the folder header). */
  count: number;
  /** Most recent `updatedAt` among its sessions (orders the groups). */
  lastActivityAt: number;
}

/** Folder fields added to every list entry. Optional: the VS Code extension never sets them. */
export interface FolderFields {
  folderId?: string;
}

/** A row of the session list. Structurally a superset of the UI's existing ConversationSummary. */
export interface SessionListItem extends FolderFields {
  id: string;
  title: string;
  updatedAt: number;
  archivedAt?: number;
  excerpt?: string;
  allowModelOutputEdits?: boolean;
  /** The session this one was forked from (any folder store; may no longer exist). */
  forkedFrom?: string;
  /** When it was pinned (epoch ms). */
  pinnedAt?: number;
  /** Position among the pinned sessions (lower first), set by drag-and-drop. */
  pinOrder?: number;
}

/** Sidebar grouping. "folder" is the new default; the others are the existing buckets. */
export type FolderGroupBy = "folder" | "date" | "status" | "none";
export const GROUP_BY_VALUES: readonly FolderGroupBy[] = ["folder", "date", "status", "none"];
export const DEFAULT_GROUP_BY: FolderGroupBy = "folder";
/** Sidebar group keys for folder groups are `folder:<SessionFolder.id>`. */
export const folderGroupKey = (folderId: string): string => `folder:${folderId}`;

// ------------------------------------------------------------ host -> webview

/** Replaces the existing `conversations` message: same fields plus the folder table. All folders are listed. */
export interface ConversationsMessage {
  type: "conversations";
  list: SessionListItem[];
  activeId?: string;
  runningConvIds?: string[];
  /** Absent (VS Code): no grouping by folder is offered. */
  folders?: SessionFolder[];
  currentFolderId?: string;
}

/** Progress of a live folder switch. The webview locks the composer between `start` and `done`/`error`. */
export interface FolderSwitchMessage {
  type: "folderSwitch";
  phase: "start" | "done" | "error";
  folderId?: string;
  path?: string;
  /** Human readable, set on `error`. */
  message?: string;
}

/** Extra fields on the existing `initialState` and `loadConversation` messages. */
export interface FolderStateFields {
  folderId?: string;
  folders?: SessionFolder[];
}

/** `conversationSearchResults` gains `partial`: transcript matches in folders not yet scanned follow in further messages with the same requestId. */
export interface SearchResultsFields {
  partial?: boolean;
  /** Final message only: the search budget ended before every transcript was searched. */
  truncated?: SearchTruncation;
}

export interface SearchTruncation {
  searched: number;
  total: number;
}

// ------------------------------------------------------------ webview -> host

/** `newConversation` gains `folderId`: start the chat in that folder (switching to it first). `none` = no folder. */
export interface NewConversationRequest {
  type: "newConversation";
  personaId?: string;
  folderId?: string;
}

/** Group header actions. `locate` asks for a folder to assign to an unknown/missing folder's sessions. */
export interface FolderActionRequest {
  type: "folderAction";
  folderId: string;
  action: "newChat" | "open" | "locate";
}

// ------------------------------------------------------------ host <-> desktop

export interface WorkspaceSwitchOptions {
  /** After the switch, select this conversation (it belongs to the target folder) instead of its last active one. */
  selectConversationId?: string;
  /** After the switch, show an empty new chat. */
  newChat?: boolean;
  /** Like `newChat`, but only when the chat on screen is an empty unsent one: picking a folder from a new chat must not open an older chat of that folder. */
  newChatIfBlank?: boolean;
}

export interface WorkspaceSwitchResult {
  /** Canonical (real) path now bound; undefined = no folder. */
  workspace?: string;
  /** false when the target was already the bound folder. */
  changed: boolean;
}

/**
 * Implemented by the desktop app and handed to the sidebar. `switchTo` is the ONE live-switch
 * routine: validate, rebind host/watchers/index/MCP, call `SidebarProvider.activateFolder`,
 * persist workspace.json and recents, push `desktop:workspace:changed`. Calls are serialized.
 */
export interface WorkspaceController {
  current(): string | undefined;
  switchTo(folder: string | null, options?: WorkspaceSwitchOptions): Promise<WorkspaceSwitchResult>;
  /** Whether the folder still exists (cached for a few seconds). */
  exists(folder: string): Promise<boolean>;
  /** Folder picker for the `locate` action; undefined = cancelled. */
  pickFolder?(): Promise<string | undefined>;
}

// ------------------------------------------------------------ pure helpers

/** `win` is passed by the caller (the host knows its platform; this file must stay free of node globals). Case-insensitive on Windows, separators and trailing slashes normalized. The group id of a real folder. */
export function comparableFolderPath(folder: string, win: boolean): string {
  // A remote workspace reference is case-sensitive and not a filesystem path: keep it as written.
  if (folder.startsWith("ssh://")) return folder.replace(/\/+$/, "");
  const slashed = folder.replace(/\\/g, "/").replace(/\/+$/, "");
  return win ? slashed.toLowerCase() : slashed;
}

export function folderDisplayName(folder: string | undefined): string {
  if (!folder) return "No folder";
  const parts = folder.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || folder;
}
