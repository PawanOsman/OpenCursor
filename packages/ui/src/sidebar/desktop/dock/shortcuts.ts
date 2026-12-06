/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Global keyboard shortcuts of the dock. "Ctrl" means Ctrl or Cmd. Everything else
// (composer, xterm, the browser view) keeps its keys; xterm asks isDockShortcut()
// so these few combinations reach the document instead of the shell.
import type { PaneId } from "../types";

export type DockShortcut =
  | { kind: "toggle"; pane: PaneId }
  | { kind: "close-focused" }
  | { kind: "expand-focused" };

export interface ShortcutEvent {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** Display strings, shared with the pane registry and menus. */
export const DOCK_SHORTCUT_LABEL = {
  terminal: "Ctrl+`",
  changes: "Ctrl+Shift+D",
  browser: "Ctrl+Shift+P",
  files: "Ctrl+Shift+F",
  closeFocused: "Ctrl+\\",
  expandFocused: "Ctrl+Shift+\\",
} as const;

export function matchDockShortcut(event: ShortcutEvent): DockShortcut | null {
  if (event.altKey || event.ctrlKey === event.metaKey) return null;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  const backquote = event.code === "Backquote" || key === "`";
  const backslash = event.code === "Backslash" || key === "\\";
  if (!event.shiftKey) {
    if (backquote) return { kind: "toggle", pane: "terminal" };
    if (backslash) return { kind: "close-focused" };
    return null;
  }
  if (backslash || key === "|") return { kind: "expand-focused" };
  if (key === "d") return { kind: "toggle", pane: "changes" };
  if (key === "p") return { kind: "toggle", pane: "browser" };
  if (key === "f") return { kind: "toggle", pane: "files" };
  return null;
}

export const isDockShortcut = (event: ShortcutEvent): boolean => matchDockShortcut(event) !== null;
