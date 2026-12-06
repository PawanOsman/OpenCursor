/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Window-level shortcuts owned by the shell (pane toggles belong to the dock).
import * as React from "react";
import { getDesktopApi } from "../../../shared/desktopApi";

export interface ShellShortcutHandlers {
  toggleSidebar(): void;
  newChat(): void;
  search(): void;
  settings(): void;
  openFolder(): void;
  back(): void;
  forward(): void;
}

export type ShellShortcut = keyof ShellShortcutHandlers | "zoomIn" | "zoomOut" | "zoomReset" | "fullScreen";

/** Maps a key event to a shell action (undefined: not ours). Exported for tests. */
export function shellShortcutFor(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">): ShellShortcut | undefined {
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (event.altKey && !mod && !event.shiftKey) {
    if (key === "ArrowLeft") return "back";
    if (key === "ArrowRight") return "forward";
    return undefined;
  }
  if (key === "F11" && !mod && !event.altKey) return "fullScreen";
  if (!mod || event.altKey) return undefined;
  // "+" needs Shift on most layouts, so zoom in is matched before the Shift branch.
  if (key === "=" || key === "+") return "zoomIn";
  if (event.shiftKey) return key === "o" ? "newChat" : undefined;
  switch (key) {
    case "b": return "toggleSidebar";
    case "k": return "search";
    case ",": return "settings";
    case "o": return "openFolder";
    case "-": return "zoomOut";
    case "0": return "zoomReset";
    default: return undefined;
  }
}

export function useShellShortcuts(handlers: ShellShortcutHandlers): void {
  const ref = React.useRef(handlers);
  ref.current = handlers;
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const action = shellShortcutFor(event);
      if (!action) return;
      event.preventDefault();
      const api = getDesktopApi();
      switch (action) {
        case "zoomIn": void api?.system.setZoom("in").catch(() => {}); break;
        case "zoomOut": void api?.system.setZoom("out").catch(() => {}); break;
        case "zoomReset": void api?.system.setZoom("reset").catch(() => {}); break;
        case "fullScreen": void api?.system.toggleFullScreen().catch(() => {}); break;
        default: ref.current[action]();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
}
