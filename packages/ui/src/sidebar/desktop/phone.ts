/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Phone layout (the web view on a phone, through Remote access). Side-by-side panes do not fit a phone: the workbench shows
// either the chat or one pane as a full-screen sheet, and the title bar's Panes menu switches between them.
import * as React from "react";
import type { DockController, PaneId } from "./types";

/** Keep in step with the `max-width: 560px` blocks in desktop.css and dock.css. */
export const PHONE_QUERY = "(max-width: 560px)";

export function useMediaQuery(query: string): boolean {
  const read = () => typeof matchMedia === "function" && matchMedia(query).matches;
  const [matches, setMatches] = React.useState(read);
  React.useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const list = matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}

export interface PhoneSheet {
  phone: boolean;
  /** The pane filling the workbench, or null when the chat shows. Off a phone: the dock's own expanded pane. */
  sheet: PaneId | null;
  showChat(): void;
  showPane(id: PaneId): void;
}

/** Which pane is the sheet: the one the user picked last if it is still open, else the most recently opened one. */
export function sheetOf(open: readonly PaneId[], expanded: PaneId | null, chat: boolean): PaneId | null {
  if (chat || !open.length) return null;
  return expanded && open.includes(expanded) ? expanded : open[open.length - 1];
}

export function usePhoneSheet(controller: DockController): PhoneSheet {
  const phone = useMediaQuery(PHONE_QUERY);
  // A phone starts on the chat, even when panes were left open on the desktop.
  const [chat, setChat] = React.useState(true);
  const { open, expanded } = controller.state;
  // Opening or picking a pane brings it up, even after "Chat" was chosen.
  const openKey = open.join(",");
  const previous = React.useRef({ openKey, expanded });
  React.useEffect(() => {
    const before = previous.current;
    previous.current = { openKey, expanded };
    if (openKey.length > before.openKey.length || (expanded && expanded !== before.expanded)) setChat(false);
  }, [openKey, expanded]);
  const showChat = React.useCallback(() => setChat(true), []);
  const showPane = React.useCallback((id: PaneId) => {
    setChat(false);
    if (controller.isOpen(id)) controller.setExpanded(id); else controller.open(id);
  }, [controller]);
  const sheet = phone ? sheetOf(open, expanded, chat) : expanded;
  // Context value: the same object until one of its fields changes.
  return React.useMemo(() => ({ phone, sheet, showChat, showPane }), [phone, sheet, showChat, showPane]);
}

export const PhoneSheetContext = React.createContext<PhoneSheet | undefined>(undefined);
export function usePhoneSheetContext(): PhoneSheet | undefined { return React.useContext(PhoneSheetContext); }
