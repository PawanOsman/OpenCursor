/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Panes the current window can show. The in-app browser is a native view of the desktop window: a web view (the app used from
// a browser through Remote access) cannot show it.
import { getDesktopApi } from "../../../shared/desktopApi";
import type { PaneId } from "../types";

export function paneAvailable(id: PaneId): boolean {
  return id !== "browser" || !getDesktopApi()?.web;
}
