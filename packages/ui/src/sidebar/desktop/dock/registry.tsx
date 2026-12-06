/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The five panes the dock can show: their toggle metadata and components.
import type * as React from "react";
import { BrowserPane } from "../panes/BrowserPane";
import { ChangesPane } from "../panes/ChangesPane";
import { FilesPane } from "../panes/FilesPane";
import { TasksPane } from "../panes/TasksPane";
import { TerminalPane } from "../panes/TerminalPane";
import { PANE_META } from "../shell/paneMeta";
import type { PaneId, PaneMeta, PaneProps } from "../types";

export interface PaneEntry { meta: PaneMeta; Component: React.ComponentType<PaneProps> }

export const PANES: Record<PaneId, PaneEntry> = {
  terminal: { meta: PANE_META.terminal, Component: TerminalPane },
  changes: { meta: PANE_META.changes, Component: ChangesPane },
  browser: { meta: PANE_META.browser, Component: BrowserPane },
  files: { meta: PANE_META.files, Component: FilesPane },
  tasks: { meta: PANE_META.tasks, Component: TasksPane },
};
