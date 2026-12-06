/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Owns the dock state (reducer + persistence) and the global pane shortcuts.
// Created once by the desktop shell and handed to the pane toggles and <PaneDock>.
import * as React from "react";
import { isPaneId, type DockController, type DockPosition, type PaneId, type PaneOpenArg } from "../types";
import { readStored, writeStored } from "../storage";
import { DEFAULT_PERSISTED, dockReducer, initialDock, isPersistedDock, persistedOf } from "./dockState";
import { matchDockShortcut } from "./shortcuts";

/** The pane that holds keyboard focus, else the one opened last. */
export function targetPane(open: readonly PaneId[]): PaneId | undefined {
  const active = document.activeElement;
  const host = active instanceof Element ? active.closest<HTMLElement>("[data-pane]") : null;
  const id = host?.dataset.pane;
  if (isPaneId(id) && open.includes(id)) return id;
  return open[open.length - 1];
}

export function useDockController(): DockController {
  const [state, dispatch] = React.useReducer(dockReducer, undefined, () => initialDock(readStored("dock", DEFAULT_PERSISTED, isPersistedDock)));

  // Only position, size and splits persist, and only when they change (a drag is a burst of changes).
  const persisted = persistedOf(state);
  const signature = JSON.stringify(persisted);
  React.useEffect(() => {
    const timer = setTimeout(() => writeStored("dock", persisted), 200);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `signature` is the content of `persisted`
  }, [signature]);

  const stateRef = React.useRef(state);
  stateRef.current = state;

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const shortcut = matchDockShortcut(event);
      if (!shortcut) return;
      if (shortcut.kind === "toggle") { event.preventDefault(); dispatch({ type: "toggle", id: shortcut.pane }); return; }
      const id = targetPane(stateRef.current.open);
      if (!id) return;
      event.preventDefault();
      if (shortcut.kind === "close-focused") dispatch({ type: "close", id });
      else dispatch({ type: "expand", id: stateRef.current.expanded === id ? null : id });
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const open = React.useCallback((id: PaneId, arg?: PaneOpenArg) => dispatch({ type: "open", id, arg }), []);
  const close = React.useCallback((id: PaneId) => dispatch({ type: "close", id }), []);
  const toggle = React.useCallback((id: PaneId) => dispatch({ type: "toggle", id }), []);
  const setExpanded = React.useCallback((id: PaneId | null) => dispatch({ type: "expand", id }), []);
  const setPosition = React.useCallback((position: DockPosition) => dispatch({ type: "position", position }), []);
  const resetLayout = React.useCallback(() => dispatch({ type: "reset" }), []);
  const setSize = React.useCallback((size: number | null) => dispatch({ type: "size", size }), []);
  const setColumnGrow = React.useCallback((grow: number[]) => dispatch({ type: "columnGrow", grow }), []);
  const setRowSplit = React.useCallback((column: number, split: number | null) => dispatch({ type: "rowSplit", column, split }), []);

  return React.useMemo<DockController>(() => ({
    state,
    isOpen: id => state.open.includes(id),
    toggle, open, close, setExpanded, setPosition, resetLayout,
    requestFor: id => state.requests[id],
    setSize, setColumnGrow, setRowSplit,
  }), [state, toggle, open, close, setExpanded, setPosition, resetLayout, setSize, setColumnGrow, setRowSplit]);
}
