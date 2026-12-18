/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Which turn groups of a long conversation are mounted. Opening a conversation mounts its newest groups; each older
// one is an empty box of a remembered or estimated height until it comes near the viewport, and stays mounted after
// that (what a reader opened or expanded in it is kept). Pure, so it is tested without React or a layout engine;
// `useTurnWindow` connects it to the list.

/** Conversations with at most this many turn groups are never windowed: every group mounts, as before. */
export const WINDOW_THRESHOLD = 30;
/** Newest groups mounted when a windowed conversation opens: at least this many... */
export const TAIL_MIN_GROUPS = 6;
/** ...and more while they are light (see `tailStart`), up to this many. */
export const TAIL_MAX_GROUPS = 24;
/** Weight (turns plus blocks) the opening groups should reach together, so a run of one-line exchanges still fills a few screens. */
export const TAIL_WEIGHT = 60;
/** Height of a group that was never measured. The same figure as `contain-intrinsic-size` of `.chat-turn-group` in sidebar.css. */
export const ESTIMATED_GROUP_HEIGHT = 300;
/** Conversations whose measured heights are kept. */
export const HEIGHT_BOOK_CONVERSATIONS = 24;

/**
 * Index of the first group mounted on opening: all groups from it to the end mount at once.
 * 0 (everything) at or below the threshold. `weightOf` is asked only for the groups walked, newest first.
 */
export function tailStart(count: number, weightOf: (index: number) => number): number {
  if (count <= WINDOW_THRESHOLD) return 0;
  let weight = 0;
  let taken = 0;
  for (let index = count - 1; index >= 0; index--) {
    if (taken >= TAIL_MAX_GROUPS || (taken >= TAIL_MIN_GROUPS && weight >= TAIL_WEIGHT)) return index + 1;
    weight += Math.max(1, weightOf(index));
    taken++;
  }
  return 0;
}

/** The mounted set of one conversation: every group from `start` on, plus the older ones in `revealed`. */
export interface TurnWindow {
  readonly start: number;
  readonly revealed: ReadonlySet<number>;
}

export const EVERYTHING: TurnWindow = { start: 0, revealed: new Set() };

/** Window of a conversation as it opens. */
export function openWindow(count: number, weightOf: (index: number) => number): TurnWindow {
  const start = tailStart(count, weightOf);
  return start === 0 ? EVERYTHING : { start, revealed: new Set() };
}

/**
 * Window after the group count changed. Mounted groups stay mounted: new groups land after `start`, and when the
 * transcript is cut short (edit, revert) the tail rule is applied again so the remaining end is mounted.
 * Returns the same object when nothing changes.
 */
export function resizeWindow(window: TurnWindow, count: number, weightOf: (index: number) => number): TurnWindow {
  if (window.start === 0 || count >= window.start + TAIL_MIN_GROUPS) return window;
  const start = Math.min(window.start, tailStart(count, weightOf));
  if (start === window.start) return window;
  if (start === 0) return EVERYTHING;
  return { start, revealed: new Set([...window.revealed].filter((index) => index < start)) };
}

/** Window with more groups mounted. Returns the same object when all of them already are. */
export function reveal(window: TurnWindow, indexes: Iterable<number>): TurnWindow {
  let revealed: Set<number> | undefined;
  for (const index of indexes) {
    if (!Number.isInteger(index) || index < 0 || index >= window.start || window.revealed.has(index)) continue;
    (revealed ??= new Set(window.revealed)).add(index);
  }
  return revealed ? { start: window.start, revealed } : window;
}

/** Whether a group is mounted. `pinned` groups always are (live work, an open approval or question, a message being edited). */
export function isMounted(window: TurnWindow, index: number, pinned?: (index: number) => boolean): boolean {
  return index >= window.start || window.revealed.has(index) || !!pinned?.(index);
}

/** Whether the window still leaves any group of the first `count` unmounted (pins aside). */
export function hasPlaceholders(window: TurnWindow, count: number): boolean {
  return Math.min(window.start, count) > window.revealed.size;
}

export interface Extent { top: number; bottom: number }

/**
 * Of the given unmounted groups, those within `margin` of the viewport (all in one coordinate space).
 * A viewport without height says nothing about what is near (not laid out yet), so nothing is returned for it.
 */
export function groupsNear(groups: readonly (Extent & { index: number })[], viewport: Extent, margin: number): number[] {
  if (!(viewport.bottom > viewport.top)) return [];
  const top = viewport.top - margin, bottom = viewport.bottom + margin;
  return groups.filter((group) => group.bottom >= top && group.top <= bottom).map((group) => group.index);
}

export interface HeightChange extends Extent {
  /** Height before and after; `top` and `bottom` are the group's edges after the change. */
  before: number;
  after: number;
  /** The group switched between an estimated height (contents skipped or not mounted) and its real one. */
  estimateChanged: boolean;
}

/**
 * How far to move the scroll position after groups changed height so the line being read stays where it is.
 * A group that lies entirely above the viewport moves everything below it, so its change is followed. So is a group that
 * starts above the viewport and switches between estimate and real height (it grows from its top). A group that only
 * changes where the reader is looking (a block they expanded) is left alone.
 */
export function scrollShift(changes: readonly HeightChange[], viewportTop: number): number {
  let shift = 0;
  for (const change of changes) {
    if (change.before === change.after) continue;
    if (change.bottom <= viewportTop + 1 || (change.estimateChanged && change.top < viewportTop)) shift += change.after - change.before;
  }
  return shift;
}

interface Page { width: number; heights: Map<number, number> }

/**
 * Measured group heights per conversation, so a group that is not mounted takes the room it had the last time it
 * was (in this conversation at this list width). Heights measured at another width are dropped: text wraps differently.
 */
export class HeightBook {
  private readonly pages = new Map<string, Page>();
  constructor(private readonly limit = HEIGHT_BOOK_CONVERSATIONS) {}

  /** Record a real (laid out, not estimated) height. */
  remember(conversation: string, width: number, index: number, height: number): void {
    if (!(height > 0) || !(width > 0) || index < 0) return;
    let page = this.pages.get(conversation);
    if (page && Math.abs(page.width - width) > 1) page = undefined;
    if (!page) page = { width, heights: new Map() };
    // Re-insert so the map's order is least recently measured first.
    this.pages.delete(conversation);
    this.pages.set(conversation, page);
    page.heights.set(index, Math.round(height));
    while (this.pages.size > this.limit) this.pages.delete(this.pages.keys().next().value as string);
  }

  /** Height for a group that is not mounted: the remembered one at this width, else the estimate. */
  heightOf(conversation: string, width: number, index: number): number {
    const page = this.pages.get(conversation);
    if (!page || Math.abs(page.width - width) > 1) return ESTIMATED_GROUP_HEIGHT;
    return page.heights.get(index) ?? ESTIMATED_GROUP_HEIGHT;
  }

  /** Forget groups from `count` on (the transcript was cut short, so those indexes will hold other content). */
  truncate(conversation: string, count: number): void {
    const page = this.pages.get(conversation);
    if (!page) return;
    for (const index of page.heights.keys()) if (index >= count) page.heights.delete(index);
  }

  forget(conversation: string): void { this.pages.delete(conversation); }
}
