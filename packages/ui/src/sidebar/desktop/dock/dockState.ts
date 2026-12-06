/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The dock's state machine as a pure reducer (open panes, expanded pane, position,
// sizes, open requests). useDockController wires it to React, storage and shortcuts.
import { isPaneId, type DockPosition, type DockState, type PaneId, type PaneOpenArg, type PaneOpenRequest } from "../types";
import { columnsOf, isSideDock, MAX_PANES } from "./layout";
import { paneAvailable } from "./availability";

export interface DockModel extends DockState {
  /** Latest open request per open pane (delivered as PaneProps.request). */
  requests: Partial<Record<PaneId, PaneOpenRequest>>;
  nonce: number;
}

/** The part of the model that survives a restart. Open panes never do: terminals and pages must not start on launch. */
export interface PersistedDock { position: DockPosition; size: number | null; columnGrow: number[]; rowSplit: Record<number, number> }

export type DockAction =
  | { type: "open"; id: PaneId; arg?: PaneOpenArg }
  | { type: "close"; id: PaneId }
  | { type: "toggle"; id: PaneId }
  | { type: "expand"; id: PaneId | null }
  | { type: "position"; position: DockPosition }
  | { type: "size"; size: number | null }
  | { type: "columnGrow"; grow: number[] }
  | { type: "rowSplit"; column: number; split: number | null }
  | { type: "reset" };

const POSITIONS: readonly DockPosition[] = ["right", "left", "top", "bottom"];
const isPosition = (value: unknown): value is DockPosition => typeof value === "string" && (POSITIONS as readonly string[]).includes(value);

export function isPersistedDock(value: unknown): value is PersistedDock {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (!isPosition(v.position)) return false;
  if (v.size !== null && !(typeof v.size === "number" && Number.isFinite(v.size) && v.size >= 100 && v.size <= 8000)) return false;
  if (!Array.isArray(v.columnGrow) || v.columnGrow.length > MAX_PANES || !v.columnGrow.every(n => typeof n === "number" && Number.isFinite(n) && n > 0)) return false;
  if (!v.rowSplit || typeof v.rowSplit !== "object" || Array.isArray(v.rowSplit)) return false;
  return Object.entries(v.rowSplit as Record<string, unknown>).every(([key, n]) => /^[0-9]$/.test(key) && typeof n === "number" && n > 0 && n < 1);
}

export const DEFAULT_PERSISTED: PersistedDock = { position: "right", size: null, columnGrow: [], rowSplit: {} };

export function initialDock(stored?: PersistedDock): DockModel {
  const base = stored ?? DEFAULT_PERSISTED;
  return { open: [], expanded: null, position: base.position, size: base.size, columnGrow: [...base.columnGrow], rowSplit: { ...base.rowSplit }, requests: {}, nonce: 0 };
}

export function persistedOf(state: DockState): PersistedDock {
  return { position: state.position, size: state.size, columnGrow: state.columnGrow, rowSplit: state.rowSplit };
}

/** Forgets the sizes of columns whose set of panes changed, so a closed pane does not leave odd proportions behind. */
function reflow(before: DockModel, open: PaneId[]): Pick<DockModel, "columnGrow" | "rowSplit"> {
  const was = columnsOf(before.open, null), now = columnsOf(open, null);
  const columnGrow = was.length === now.length ? before.columnGrow : [];
  const rowSplit: Record<number, number> = {};
  now.forEach((column, index) => {
    const old = was[index];
    if (column.length === 2 && old && old.length === 2 && old[0] === column[0] && old[1] === column[1] && before.rowSplit[index] !== undefined) rowSplit[index] = before.rowSplit[index];
  });
  return { columnGrow, rowSplit };
}

const without = <T>(record: Partial<Record<PaneId, T>>, id: PaneId) => {
  const next = { ...record };
  delete next[id];
  return next;
};

export function dockReducer(state: DockModel, action: DockAction): DockModel {
  switch (action.type) {
    case "open": {
      if (!isPaneId(action.id) || !paneAvailable(action.id)) return state;
      const already = state.open.includes(action.id);
      if (already && !action.arg && (state.expanded === null || state.expanded === action.id)) return state;
      if (!already && state.open.length >= MAX_PANES) return state;
      const open = already ? state.open : [...state.open, action.id];
      const nonce = action.arg ? state.nonce + 1 : state.nonce;
      // A pane that mounts fresh must not see the request of its previous life.
      const requests = action.arg ? { ...state.requests, [action.id]: { nonce, arg: action.arg } } : already ? state.requests : without(state.requests, action.id);
      return { ...state, ...(already ? {} : reflow(state, open)), open, expanded: state.expanded === action.id ? state.expanded : null, requests, nonce };
    }
    case "close": {
      if (!state.open.includes(action.id)) return state;
      const open = state.open.filter(id => id !== action.id);
      return { ...state, ...reflow(state, open), open, expanded: state.expanded === action.id ? null : state.expanded, requests: without(state.requests, action.id) };
    }
    case "toggle":
      return dockReducer(state, { type: state.open.includes(action.id) ? "close" : "open", id: action.id });
    case "expand":
      if (action.id !== null && !state.open.includes(action.id)) return state;
      return state.expanded === action.id ? state : { ...state, expanded: action.id };
    case "position": {
      if (!isPosition(action.position) || action.position === state.position) return state;
      // Width and height are different quantities: switching axis forgets the size.
      return { ...state, position: action.position, size: isSideDock(action.position) === isSideDock(state.position) ? state.size : null };
    }
    case "size":
      return { ...state, size: action.size !== null && Number.isFinite(action.size) ? Math.round(action.size) : null };
    case "columnGrow":
      return { ...state, columnGrow: action.grow.filter(n => Number.isFinite(n) && n > 0).length === action.grow.length ? action.grow.slice(0, MAX_PANES) : [] };
    case "rowSplit": {
      const rowSplit = { ...state.rowSplit };
      if (action.split === null || !Number.isFinite(action.split)) delete rowSplit[action.column];
      else rowSplit[action.column] = Math.min(0.95, Math.max(0.05, action.split));
      return { ...state, rowSplit };
    }
    case "reset":
      return { ...state, size: null, columnGrow: [], rowSplit: {} };
  }
}
