/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure state helpers of the Files pane: flattening the lazily loaded tree into
// rows, and the preview/pinned tab strip.
import type { FsEntry } from "../../../shared/desktopApi";

export interface DirState {
  entries: FsEntry[];
  truncated: boolean;
  status: "loading" | "ready" | "error";
  error?: string;
}

export type TreeRow =
  | { kind: "entry"; id: string; entry: FsEntry; depth: number; expanded: boolean }
  | { kind: "loading" | "empty" | "error" | "more"; id: string; depth: number; dir: string; text?: string };

/** Entries a click can open or expand (links that leave the folder are listed but inert). */
export const isOpenable = (entry: FsEntry) => !entry.outside;

export function flattenTree(dirs: Readonly<Record<string, DirState>>, expanded: ReadonlySet<string>, path = "", depth = 0): TreeRow[] {
  const state = dirs[path];
  if (!state || state.status === "loading" && state.entries.length === 0) return [{ kind: "loading", id: `loading:${path}`, depth, dir: path }];
  if (state.status === "error" && state.entries.length === 0) return [{ kind: "error", id: `error:${path}`, depth, dir: path, text: state.error }];
  const rows: TreeRow[] = [];
  for (const entry of state.entries) {
    const open = entry.dir && isOpenable(entry) && expanded.has(entry.path);
    rows.push({ kind: "entry", id: entry.path, entry, depth, expanded: open });
    if (open) {
      const child = dirs[entry.path];
      if (child && child.status === "ready" && child.entries.length === 0 && !child.truncated) rows.push({ kind: "empty", id: `empty:${entry.path}`, depth: depth + 1, dir: entry.path });
      else rows.push(...flattenTree(dirs, expanded, entry.path, depth + 1));
    }
  }
  if (state.truncated) rows.push({ kind: "more", id: `more:${path}`, depth, dir: path });
  return rows;
}

/** Folders that must be listed so `path` is visible: "a/b/c.ts" -> ["", "a", "a/b"]. */
export function ancestorsOf(path: string): string[] {
  const parts = path.split("/").filter(Boolean);
  const result = [""];
  for (let i = 1; i < parts.length; i++) result.push(parts.slice(0, i).join("/"));
  return result;
}

// ---------------------------------------------------------------- tabs

export interface FileTab { path: string; pinned: boolean }
export interface TabsState { tabs: FileTab[]; active: string | null }

export const NO_TABS: TabsState = { tabs: [], active: null };

/** A single click shows a preview tab that the next preview replaces; `pin` (double click) keeps it. */
export function openTab(state: TabsState, path: string, pin = false): TabsState {
  const existing = state.tabs.find(tab => tab.path === path);
  if (existing) {
    const tabs = pin && !existing.pinned ? state.tabs.map(tab => tab.path === path ? { ...tab, pinned: true } : tab) : state.tabs;
    return { tabs, active: path };
  }
  const preview = pin ? -1 : state.tabs.findIndex(tab => !tab.pinned);
  if (preview >= 0) return { tabs: state.tabs.map((tab, index) => index === preview ? { path, pinned: false } : tab), active: path };
  return { tabs: [...state.tabs, { path, pinned: pin }], active: path };
}

export function closeTab(state: TabsState, path: string): TabsState {
  const index = state.tabs.findIndex(tab => tab.path === path);
  if (index < 0) return state;
  const tabs = state.tabs.filter(tab => tab.path !== path);
  const active = state.active === path ? (tabs[index] ?? tabs[index - 1])?.path ?? null : state.active;
  return { tabs, active };
}
