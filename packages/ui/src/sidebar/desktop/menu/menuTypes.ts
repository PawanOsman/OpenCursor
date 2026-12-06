/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Contract of the hierarchical desktop menu (see SPEC6-menus.md). Menu.tsx re-exports these names, so every
// existing `DkMenuItem` user keeps compiling; `kind: "submenu"` is the only addition to the item union.
import type { IconName } from "../../../shared/icons";

export type DkLeafItem =
  | { kind?: "item"; label: string; icon?: IconName; shortcut?: string; disabled?: boolean; danger?: boolean; keepOpen?: boolean; /** Tooltip, e.g. a full path. */ title?: string; onSelect(): void }
  | { kind: "check"; label: string; checked: boolean; shortcut?: string; disabled?: boolean; keepOpen?: boolean; onSelect(): void }
  | { kind: "radio"; label: string; checked: boolean; hint?: string; disabled?: boolean; onSelect(): void }
  | { kind: "label"; text: string }
  | { kind: "separator" };

/** A row that opens a flyout (or, in drill mode, replaces the list). Its `items` may themselves hold submenus. */
export interface DkSubmenuItem {
  kind: "submenu";
  label: string;
  icon?: IconName;
  /** Muted current value shown before the chevron, e.g. "Folder" for Group by. */
  hint?: string;
  disabled?: boolean;
  items: DkMenuItem[];
  minWidth?: number;
}

export type DkMenuItem = DkLeafItem | DkSubmenuItem;

/** Opening/closing behaviour shared by the root menu and every flyout level. */
export const SUBMENU_TIMING = {
  /** Pointer must rest on a submenu row this long before it opens (clicks and keys open at once). */
  openDelayMs: 120,
  /** An open flyout stays while the pointer travels towards it, re-checked this often. */
  graceMs: 300,
  /** While the pointer moved this recently inside the safe triangle, a pending sibling switch keeps waiting. */
  travelMs: 120,
  /** Type-ahead buffer is cleared after this much idle time. */
  typeaheadMs: 700,
  /** Below this viewport width the menu uses drill-in navigation instead of flyouts. */
  drillMaxWidth: 560,
} as const;

export interface Point { x: number; y: number }
export interface Box { left: number; top: number; right: number; bottom: number }

/** Everything the Session submenu of the application menu needs; built next to the other desktop actions in App.tsx. */
export interface SessionMenuModel {
  /** False without an active conversation. */
  canAct: boolean;
  running: boolean;
  pinned: boolean;
  onRename?(): void;
  onPin(): void;
  onFork(): void;
  onArchive(): void;
  onDelete(): void;
  onExport(format: "json" | "markdown"): void;
  onNewWorktree?(): void;
  onReview?(): void;
  onGoal?(): void;
  onSteer?(): void;
  /** Title "More" menu extras. */
  allowOutputEdits?: boolean;
  onToggleOutputEdits?(): void;
  onOpenBrowser?(): void;
}

/** Group-by choice mirrored in the application menu (same setter the sidebar filter menu uses). */
export interface GroupByModel {
  value: string;
  /** Whether "Folder" is offered (a folder list exists). */
  folders: boolean;
  set(id: string): void;
}
