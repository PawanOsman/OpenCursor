/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure layout math of the pane dock: which panes share a column, how wide each
// column is, where the two-pane splits sit and how big the dock is next to the
// chat. No React and no DOM so it can be unit tested. Sizes of columns and splits
// are stored as fractions of the dock, so they survive window resizes.
import { PANE_ORDER, type DockPosition, type PaneId } from "../types";

export const MAX_PANES = PANE_ORDER.length;
/** Smallest width/height of a pane inside the dock. */
export const MIN_PANE = 120;
/** Smallest dock along its axis (width for left/right, height for top/bottom). */
export const MIN_DOCK_SIDE = 280;
export const MIN_DOCK_BLOCK = 140;
/** Room the chat always keeps. */
export const MIN_CHAT_SIDE = 340;
export const MIN_CHAT_BLOCK = 160;
/** Narrowest useful pane column of a side dock, and the least room the chat keeps once the dock claims more for its columns. */
export const MIN_COLUMN = 240;
export const MIN_CHAT_SQUEEZED = 220;
export const KEY_STEP = 16;

export interface Rect { x: number; y: number; w: number; h: number }
export interface Size { w: number; h: number }

export const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

/** Left/right docks take width, top/bottom docks take height. */
export const isSideDock = (position: DockPosition) => position === "left" || position === "right";

/**
 * Columns of at most two panes, filled in opening order: [p1,p2] [p3,p4] [p5].
 * An expanded pane is alone and fills the workbench.
 */
export function columnsOf(open: readonly PaneId[], expanded: PaneId | null): PaneId[][] {
  if (expanded && open.includes(expanded)) return [[expanded]];
  const unique = open.filter((id, index) => PANE_ORDER.includes(id) && open.indexOf(id) === index);
  const columns: PaneId[][] = [];
  for (let i = 0; i < unique.length; i += 2) columns.push(unique.slice(i, i + 2));
  return columns;
}

/** Positive, finite grow values for `count` columns as fractions that sum to 1 (equal when missing or invalid). */
export function normalizeGrow(grow: readonly number[] | undefined, count: number): number[] {
  if (count <= 0) return [];
  const valid = !!grow && grow.length === count && grow.every(value => Number.isFinite(value) && value > 0);
  const raw = valid ? grow! : Array.from({ length: count }, () => 1);
  const sum = raw.reduce((a, b) => a + b, 0);
  return raw.map(value => value / sum);
}

/**
 * Column widths in px for a dock `total` px wide. Every column keeps at least `min`;
 * the rest is shared in proportion to `grow`. Too narrow for that: equal columns.
 */
export function columnWidths(grow: readonly number[] | undefined, count: number, total: number, min = MIN_PANE): number[] {
  const fractions = normalizeGrow(grow, count);
  if (count === 0) return [];
  if (total <= 0) return fractions.map(() => 0);
  if (total < count * min) return fractions.map(() => total / count);
  const widths = fractions.map(f => f * total);
  const pinned = new Array<boolean>(count).fill(false);
  for (let round = 0; round < count; round++) {
    let changed = false;
    for (let i = 0; i < count; i++) if (!pinned[i] && widths[i] < min) { pinned[i] = true; changed = true; }
    if (!changed) break;
    const pinnedTotal = pinned.filter(Boolean).length * min;
    const freeWeight = fractions.reduce((sum, f, i) => sum + (pinned[i] ? 0 : f), 0);
    for (let i = 0; i < count; i++) widths[i] = pinned[i] ? min : freeWeight > 0 ? fractions[i] / freeWeight * (total - pinnedTotal) : 0;
  }
  return widths;
}

/** Moves the boundary after column `index` by `delta` px; both neighbours keep `min`. Returns new widths. */
export function resizeColumns(widths: readonly number[], index: number, delta: number, min = MIN_PANE): number[] {
  const next = [...widths];
  if (index < 0 || index + 1 >= next.length || !Number.isFinite(delta)) return next;
  const pair = next[index] + next[index + 1];
  if (pair < min * 2) return next;
  const left = clamp(next[index] + delta, min, pair - min);
  next[index] = left;
  next[index + 1] = pair - left;
  return next;
}

/** Share (0..1) of the first pane of a two-pane column of `total` px; each pane keeps `min`. */
export function clampSplit(split: number | undefined, total: number, min = MIN_PANE): number {
  const value = split !== undefined && Number.isFinite(split) ? split : 0.5;
  if (total <= 0) return clamp(value, 0.05, 0.95);
  if (total < min * 2) return 0.5;
  return clamp(value, min / total, 1 - min / total);
}

/** Split after dragging the boundary of a two-pane column by `delta` px from `startSplit`. */
export function resizeSplit(startSplit: number | undefined, total: number, delta: number, min = MIN_PANE): number {
  if (total <= 0 || !Number.isFinite(delta)) return clampSplit(startSplit, total, min);
  const first = clampSplit(startSplit, total, min) * total;
  return clampSplit((first + delta) / total, total, min);
}

/**
 * Rectangles (fractions of the dock) of every pane. `columns` come from columnsOf(open, null) so hidden panes keep a
 * place; the expanded pane gets the whole dock. `size` (px) applies the minimum widths/heights.
 */
export function layoutRects(columns: readonly (readonly PaneId[])[], grow: readonly number[] | undefined, rowSplit: Readonly<Record<number, number>>, expanded: PaneId | null, size?: Size): Partial<Record<PaneId, Rect>> {
  const rects: Partial<Record<PaneId, Rect>> = {};
  const total = size?.w ?? 0;
  const fractions = total > 0 ? columnWidths(grow, columns.length, total).map(w => w / total) : normalizeGrow(grow, columns.length);
  let x = 0;
  columns.forEach((column, index) => {
    const w = fractions[index];
    if (column.length === 1) rects[column[0]] = { x, y: 0, w, h: 1 };
    else if (column.length === 2) {
      const split = clampSplit(rowSplit[index], size?.h ?? 0);
      rects[column[0]] = { x, y: 0, w, h: split };
      rects[column[1]] = { x, y: split, w, h: 1 - split };
    }
    x += w;
  });
  if (expanded && rects[expanded]) rects[expanded] = { x: 0, y: 0, w: 1, h: 1 };
  return rects;
}

// ---------------------------------------------------------------- dock next to the chat

/**
 * Limits of the dock size. A side dock with several columns needs MIN_COLUMN px per column, which it takes from the
 * chat (down to MIN_CHAT_SQUEEZED) instead of squeezing its panes into unusable slivers.
 */
export function dockLimits(position: DockPosition, total: number, columns = 1): { min: number; max: number } {
  const side = isSideDock(position);
  let min = side ? MIN_DOCK_SIDE : MIN_DOCK_BLOCK;
  if (side && columns > 1) {
    const wanted = columns * MIN_COLUMN;
    min = Math.max(min, total > 0 ? Math.min(wanted, total - MIN_CHAT_SQUEEZED) : wanted);
  }
  const chat = side ? MIN_CHAT_SIDE : MIN_CHAT_BLOCK;
  return { min, max: total > 0 ? Math.max(min, total - chat) : Number.POSITIVE_INFINITY };
}

export function clampDockSize(size: number, position: DockPosition, total: number, columns = 1): number {
  const { min, max } = dockLimits(position, total, columns);
  return Math.round(clamp(Number.isFinite(size) ? size : min, min, max));
}

/** Size used until the user drags: 420 · 55% with a browser · 640 with two or more columns · 320 for top/bottom. */
export function defaultDockSize(position: DockPosition, total: number, columnCount: number, hasBrowser: boolean): number {
  let size = isSideDock(position) ? 420 : 320;
  if (isSideDock(position)) {
    if (hasBrowser && total > 0) size = Math.round(total * 0.55);
    if (columnCount >= 2) size = Math.max(size, 640);
  }
  return clampDockSize(size, position, total, columnCount);
}

/** Dock growth for a pointer movement of `delta` px along the divider's axis (positive = right/down). */
export function dockGrowth(position: DockPosition, delta: number): number {
  return position === "right" || position === "bottom" ? -delta : delta;
}
