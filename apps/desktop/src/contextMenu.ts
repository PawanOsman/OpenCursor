/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Right-click in the chat window. Electron shows no menu of its own (the application menu is removed and there is no
// default context menu), so without this a text field such as the composer offers no Cut, Copy or Paste.
import { BrowserWindow, Menu, type WebContents } from "electron";
import { contextMenuEntries, type ContextMenuParams } from "./contextMenuModel";

/** Shows the editing menu for the given right-click parameters. Returns whether a menu was shown. */
export function showContextMenu(contents: WebContents, params: ContextMenuParams): boolean {
  const entries = contextMenuEntries(params);
  if (!entries.length) return false;
  Menu.buildFromTemplate(entries).popup({ window: BrowserWindow.fromWebContents(contents) ?? undefined });
  return true;
}

/** The event only reaches the host for right-clicks the page did not handle itself (the file tree, terminal and others cancel theirs). */
export function registerContextMenu(contents: WebContents): void {
  contents.on("context-menu", (_event, params) => { showContextMenu(contents, params); });
}
