/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Contract between the desktop shell (chrome bar, sidebar, title row), the pane
// dock and the panes. Everything under sidebar/desktop/ is Electron-only: it is
// injected into <App> by apps/desktop/src/renderer.tsx (see DesktopUi) so the VS
// Code webview bundle never includes it. See SPEC.md for the full design.
import type * as React from "react";
import type { IconName } from "../../shared/icons";
import type { SessionFolder } from "@opencursor/core/shared/sessionFolders";
import type { BackgroundJob, ConversationSummary, PendingChangeInfo, Turn } from "../types";
import type { SessionMenuModel } from "./menu/menuTypes";

// ---------------------------------------------------------------- panes

export type PaneId = "terminal" | "changes" | "browser" | "files" | "tasks";

/** Order in which panes are laid out and offered in menus. Panes fill columns of two in the order they were opened. */
export const PANE_ORDER: readonly PaneId[] = ["terminal", "changes", "browser", "files", "tasks"];

export const isPaneId = (value: unknown): value is PaneId => typeof value === "string" && (PANE_ORDER as readonly string[]).includes(value);

export interface PaneMeta {
  id: PaneId;
  label: string;
  icon: IconName;
  /** Display string of the global toggle, e.g. "Ctrl+`" (undefined: none). */
  shortcut?: string;
}

/** What another pane (or the title row) asks a pane to do when it opens it. */
export type PaneOpenArg =
  | { kind: "file"; path: string; line?: number }
  | { kind: "url"; url: string }
  | { kind: "terminal"; command?: string; /** Directory (absolute or relative to the folder) to `cd` into before the command. */ cwd?: string; shell?: "bash" | "powershell"; /** Open a shell in the home directory of this SSH host (no folder, no session). */ hostId?: string };

/** Open request delivered to a pane; `nonce` changes on every request so repeated identical requests are seen. */
export interface PaneOpenRequest { nonce: number; arg: PaneOpenArg }

export interface PaneProps {
  /** Absolute folder the pane works in: the conversation's worktree, else the app's working folder. Undefined = no folder chosen. */
  root: string | undefined;
  /** This pane fills the whole workbench. */
  expanded: boolean;
  /** The pane is laid out and visible (false while another pane is expanded). Native overlays (browser) must hide when false. */
  visible: boolean;
  onExpand(): void;
  onClose(): void;
  /** Open (or focus) another pane, optionally handing it something to show. */
  onOpenPane(id: PaneId, arg?: PaneOpenArg): void;
  /** Latest request addressed to this pane, if any. */
  request?: PaneOpenRequest;
}

/** Shared pane header, implemented by dock/PaneHeader.tsx and used by every pane. */
export interface PaneHeaderProps {
  title: string;
  icon?: IconName;
  /** Replaces the plain title: terminal tabs, browser tabs + address bar, etc. Receives the remaining width. */
  lead?: React.ReactNode;
  /** Buttons placed before the expand/close buttons. */
  actions?: React.ReactNode;
  expanded: boolean;
  onExpand(): void;
  onClose(): void;
  /** Extra row under the header (browser address bar). */
  subheader?: React.ReactNode;
}

// ---------------------------------------------------------------- dock

export type DockPosition = "right" | "left" | "top" | "bottom";

export interface DockState {
  /** Open panes in the order they were opened (max 5, no duplicates). */
  open: PaneId[];
  /** The pane that fills the workbench, or null. */
  expanded: PaneId | null;
  position: DockPosition;
  /** Size of the dock along its axis in px (width for left/right, height for top/bottom); null = automatic. */
  size: number | null;
  /** Share of each column's width, by column index (flex-grow values). */
  columnGrow: number[];
  /** Share (0..1) of the first pane in each two-pane column, by column index. */
  rowSplit: Record<number, number>;
}

/** Everything the shell needs to drive the dock; created once by useDockController() (dock/useDockController.ts). */
export interface DockController {
  state: DockState;
  isOpen(id: PaneId): boolean;
  toggle(id: PaneId): void;
  open(id: PaneId, arg?: PaneOpenArg): void;
  close(id: PaneId): void;
  setExpanded(id: PaneId | null): void;
  setPosition(position: DockPosition): void;
  /** Forget sizes/splits (the Move/Fill menu's reset). */
  resetLayout(): void;
  /** Request for a pane, passed to it as PaneProps.request. */
  requestFor(id: PaneId): PaneOpenRequest | undefined;
  /** Layout setters used by the dock's splitters. */
  setSize(size: number | null): void;
  setColumnGrow(grow: number[]): void;
  /** `null` forgets the split of that column. */
  setRowSplit(column: number, split: number | null): void;
}

export interface PaneDockProps {
  controller: DockController;
  root: string | undefined;
}

// ---------------------------------------------------------------- session data (shell -> dock -> panes)

/** Callbacks into <App> that panes need (they post the existing webview messages). */
export interface DesktopSessionActions {
  /** Open the existing diff view for an agent-edited file. */
  reviewChange(path: string): void;
  keepChange(path: string): void;
  undoChange(path: string): void;
  keepAll(): void;
  undoAll(): void;
  /** Cancel a running Shell/AwaitShell/RunChecks/Task call (posts cancelSubagent). */
  stopTask(callId: string): void;
  /** Open a subagent (Task call) transcript in the chat. */
  openSubagent(callId: string): void;
  /** Ask the agent to resume an interrupted subagent (posts resumeSubagent). */
  resumeSubagent?(callId: string, agentId?: string): void;
  /** Stop a detached background command (posts stopBackground). */
  stopBackground?(id: string): void;
}

/** Conversation data panes derive their content from; provided by <DesktopLayout> via DesktopSessionContext. */
export interface DesktopSessionData {
  conversationId: string | undefined;
  root: string | undefined;
  running: boolean;
  turns: Turn[];
  pendingChanges: PendingChangeInfo[];
  usedTokens: number;
  contextTotal: number;
  /** Detached background commands of the conversation that are still running. */
  background?: BackgroundJob[];
  /** Ids of every command of the conversation whose process is still alive; absent until the host has reported. */
  liveJobs?: ReadonlySet<string>;
  actions: DesktopSessionActions;
}

// ---------------------------------------------------------------- shell <-> App

/** Host facts supplied by the desktop shell (folder, branch, privilege). */
export interface DesktopEnvironment {
  workspace?: string;
  branch?: string;
  elevated?: boolean;
  platform?: string;
}

/**
 * What a conversation in the list needs from the user, beyond running: the agent is waiting for an answer or an approval ("input"),
 * or a run ended while the conversation was not open and has not been looked at since ("done", "error").
 */
export type ThreadAttention = "input" | "done" | "error";

/** Everything <App> hands to <DesktopLayout>; the layout renders the whole window around `chat`. */
export interface DesktopLayoutProps {
  environment: DesktopEnvironment;
  conversations: ConversationSummary[];
  activeId: string | undefined;
  runningIds: ReadonlySet<string>;
  /** Conversations that need a look; absent = none. */
  attention?: ReadonlyMap<string, ThreadAttention>;
  /** Every folder that owns sessions (desktop). Absent before the first list: the sidebar falls back to date groups. */
  folders?: SessionFolder[];
  /** The folder the app is bound to now (SessionFolder.id). */
  currentFolderId?: string;
  /** A live folder switch is in progress. */
  folderSwitching?: boolean;
  /** Active conversation title, or the subagent's description while one is open. */
  title: string;
  /** Set while a subagent transcript is open in the chat. */
  subagent?: { title: string; onBack(): void };
  /** The existing "More" menu element (new worktree chat, review, goal, fork, archive, export...). */
  titleMenu: React.ReactNode;
  session: DesktopSessionData;
  onNew(): void;
  onSelect(id: string): void;
  /** Opens the existing History/search overlay. */
  onSearch(): void;
  onSettings(): void;
  onCustomize(): void;
  onFork(id: string): void;
  onPin(id: string, pinned: boolean): void;
  onArchive(id: string): void;
  onDelete(id: string): void;
  onExport(id: string, format?: "json" | "markdown"): void;
  /** Session submenu of the application menu (File/Edit/View/Session/...). Absent: the submenu is hidden. */
  sessionMenu?: SessionMenuModel;
  onChooseFolder(path?: string): void;
  /** Returns to chatting without a folder (switches live, no restart). Absent: the action is not offered. */
  onCloseFolder?(): void;
  /** A notice shown right below the window chrome (for example an available update), above the conversation. */
  banner?: React.ReactNode;
  /** Starts a new chat in that folder (switching to it first). `none` = without a folder. */
  onNewInFolder?(folderId: string): void;
  /** Folder header actions: open the folder, or locate a missing one. */
  onFolderAction?(folderId: string, action: "open" | "locate"): void;
  /** Rename a session of any folder (empty title = back to the automatic one). Absent: renaming is not offered. */
  onRename?(id: string, title: string): void;
  /** Bumped by the application menu's Session > Rename: the title row of the open session starts editing. */
  renameTick?: number;
  /** The user's manual folder-group order (group keys `folder:<id>`). */
  groupOrder?: readonly string[];
  /** Complete order of the pinned sessions after a drag or Move up/down. */
  onReorderPinned?(ids: string[]): void;
  /** Complete order of the folder groups after a drag or Move up/down ([] = automatic order). */
  onSetGroupOrder?(order: string[]): void;
  /** Starts a conversation in a new isolated git worktree (posts createWorktreeConversation). */
  onNewWorktree(): void;
  /** The chat column: <div className="app dk-chat">...</div>. */
  chat: React.ReactNode;
}

export interface EnvPillsProps {
  environment: DesktopEnvironment;
  onChooseFolder(path?: string): void;
  onCloseFolder?(): void;
  onNewWorktree(): void;
}

/** Desktop UI injected by apps/desktop/src/renderer.tsx. */
export interface DesktopUi {
  Layout: React.ComponentType<DesktopLayoutProps>;
  /** Rendered by <App> directly above the composer of a brand-new chat. */
  EnvPills: React.ComponentType<EnvPillsProps>;
}
