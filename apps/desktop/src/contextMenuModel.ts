/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// What the native right-click menu of the chat window offers. Pure (no Electron import), so it can be tested without a window.

/** The parts of Electron's `context-menu` parameters the menu depends on. */
export interface ContextMenuParams {
  isEditable: boolean;
  selectionText: string;
  editFlags: { canUndo: boolean; canRedo: boolean; canCut: boolean; canCopy: boolean; canPaste: boolean; canSelectAll: boolean };
}

export type ContextMenuEntry =
  | { role: "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll"; enabled: boolean }
  | { type: "separator" };

/**
 * A text field gets the usual editing menu, selected text elsewhere (a message, a file preview) gets Copy and Select All,
 * and anything else gets no menu at all. Elements with their own right-click menu never get here: the page cancels the
 * event, so the host is not asked.
 */
export function contextMenuEntries(params: ContextMenuParams): ContextMenuEntry[] {
  const flags = params.editFlags;
  if (params.isEditable) {
    return [
      { role: "undo", enabled: flags.canUndo }, { role: "redo", enabled: flags.canRedo },
      { type: "separator" },
      { role: "cut", enabled: flags.canCut }, { role: "copy", enabled: flags.canCopy }, { role: "paste", enabled: flags.canPaste },
      { type: "separator" },
      { role: "selectAll", enabled: flags.canSelectAll },
    ];
  }
  if (params.selectionText.trim()) return [{ role: "copy", enabled: flags.canCopy }, { type: "separator" }, { role: "selectAll", enabled: flags.canSelectAll }];
  return [];
}
