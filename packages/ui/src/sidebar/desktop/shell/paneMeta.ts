/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Labels, glyphs and shortcuts the chrome shows for each pane (the dock owns the behaviour).
import type { DockPosition, PaneId, PaneMeta } from "../types";
import { DOCK_SHORTCUT_LABEL } from "../dock/shortcuts";
import { paneAvailable } from "../dock/availability";

export const PANE_META: Record<PaneId, PaneMeta> = {
  tasks: { id: "tasks", label: "Tasks", icon: "task" },
  terminal: { id: "terminal", label: "Terminal", icon: "terminal", shortcut: DOCK_SHORTCUT_LABEL.terminal },
  changes: { id: "changes", label: "Changes", icon: "diff", shortcut: DOCK_SHORTCUT_LABEL.changes },
  browser: { id: "browser", label: "Browser", icon: "globe", shortcut: DOCK_SHORTCUT_LABEL.browser },
  files: { id: "files", label: "Files", icon: "folder", shortcut: DOCK_SHORTCUT_LABEL.files },
};

/** Toggle buttons of the title row, left to right. */
export const TOGGLE_ORDER: readonly PaneId[] = (["terminal", "changes", "browser", "files"] as const).filter(paneAvailable);

export const DOCK_POSITIONS: { id: DockPosition; label: string }[] = [
  { id: "right", label: "Right" },
  { id: "left", label: "Left" },
  { id: "bottom", label: "Bottom" },
  { id: "top", label: "Top" },
];

/** ARIA form of a display shortcut ("Ctrl+Shift+D" -> "Control+Shift+D"). */
export const ariaShortcut = (shortcut?: string) => shortcut?.replace(/^Ctrl/, "Control").replace("+`", "+Backquote");
