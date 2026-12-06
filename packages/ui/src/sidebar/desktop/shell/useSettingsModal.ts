/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Open/close state of the in-window settings dialog, driven by main-process events.
import * as React from "react";
import { getDesktopApi, type DesktopSettingsApi } from "../../../shared/desktopApi";

export interface SettingsModalState {
  open: boolean;
  /** Counts openings, so every opening gets a fresh settings page (the host re-sends state on mount). */
  session: number;
  /** Bumped when "open" arrives while the dialog is already open (focus it, do not reload it). */
  focusTick: number;
  close(): void;
}

export function useSettingsModal(api: DesktopSettingsApi | undefined = getDesktopApi()?.settings): SettingsModalState {
  const [view, setView] = React.useState({ open: false, session: 0, focusTick: 0 });
  React.useEffect(() => {
    if (!api) return;
    return api.onEvent(event => {
      if (event.type === "open") setView(prev => prev.open ? { ...prev, focusTick: prev.focusTick + 1 } : { open: true, session: prev.session + 1, focusTick: prev.focusTick });
      else if (event.type === "close") setView(prev => prev.open ? { ...prev, open: false } : prev);
    });
  }, [api]);
  const close = React.useCallback(() => {
    setView(prev => prev.open ? { ...prev, open: false } : prev);
    api?.close();
  }, [api]);
  return { ...view, close };
}
