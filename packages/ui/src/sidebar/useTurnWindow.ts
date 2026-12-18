/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Connects `turnWindow` to the chat list: which turn groups to mount on this render, and mounting the others as
// they come near the viewport. The list renders one `.chat-turn-group` element per group either way; a group that is
// not mounted is the same element without children, at a fixed height, marked `data-unmounted`. Keeping the element
// means the list's resize watcher sees the change of height when the group mounts and keeps the reader's place.
import * as React from "react";
import { EVERYTHING, HeightBook, groupsNear, hasPlaceholders, isMounted, openWindow, resizeWindow, reveal, type TurnWindow } from "./turnWindow";

/** Attribute of a group that is not mounted. */
export const UNMOUNTED_ATTRIBUTE = "data-unmounted";
/** Attribute carrying a group's index, set on every group of a windowed conversation. */
export const GROUP_INDEX_ATTRIBUTE = "data-group-index";
/** Unmounted groups mount within this distance of the viewport, as a share of the viewport's height. */
export const MOUNT_MARGIN_VIEWPORTS = 1;

const UNMOUNTED_GROUPS = `:scope > .chat-turn-group[${UNMOUNTED_ATTRIBUTE}]`;
const indexOf = (group: Element): number => Number(group.getAttribute(GROUP_INDEX_ATTRIBUTE) ?? NaN);

/** Without these the list cannot tell what is near the viewport (jsdom, very old webviews): every group mounts. */
const supported = (): boolean => typeof IntersectionObserver !== "undefined" && typeof ResizeObserver !== "undefined";

export interface TurnWindowView {
  /** Whether any group of this conversation was ever left unmounted (its groups then carry their index). */
  windowed: boolean;
  isMounted(index: number): boolean;
  /** Height for a group that is not mounted. */
  heightOf(index: number): number;
  /** Report a group element's real height (laid out, not estimated). Stable identity. */
  measured(group: Element, height: number, listWidth: number): void;
}

interface State { key: string; count: number; window: TurnWindow; windowed: boolean }

/**
 * @param resetKey Changes whenever the list is opened anew (another conversation, returning from a subagent tab): the window starts over.
 * @param conversation Id the measured heights are kept under; empty for a chat without an id (nothing is kept).
 * @param weightOf Rough size of a group (turns plus blocks), asked for the newest groups only.
 * @param pinned Groups that must be mounted whatever their position. Asked for unmounted groups only.
 */
export function useTurnWindow(
  scrollRef: React.RefObject<HTMLElement | null>,
  resetKey: string,
  conversation: string,
  count: number,
  weightOf: (index: number) => number,
  pinned: (index: number) => boolean,
): TurnWindowView {
  const [, repaint] = React.useReducer((n: number) => n + 1, 0);
  const book = React.useRef<HeightBook | null>(null);
  book.current ??= new HeightBook();
  const stateRef = React.useRef<State>({ key: resetKey, count: 0, window: EVERYTHING, windowed: false });
  const conversationRef = React.useRef(conversation);
  conversationRef.current = conversation;

  // Derived while rendering, from the previous value and this render's inputs only (the same inputs give the same result twice).
  let state = stateRef.current;
  if (!supported()) {
    if (state.window !== EVERYTHING || state.key !== resetKey) state = { key: resetKey, count, window: EVERYTHING, windowed: false };
  } else if (state.key !== resetKey || (state.count === 0 && count > 0)) {
    const window = openWindow(count, weightOf);
    state = { key: resetKey, count, window, windowed: window.start > 0 };
  } else if (state.count !== count) {
    if (count < state.count && conversation) book.current.truncate(conversation, count);
    state = { ...state, count, window: resizeWindow(state.window, count, weightOf) };
  }
  // A pinned group mounts and then stays mounted like any other, so it is not torn down the moment its work ends.
  if (hasPlaceholders(state.window, count)) {
    let pins: number[] | undefined;
    for (let index = Math.min(state.window.start, count) - 1; index >= 0; index--) {
      if (!state.window.revealed.has(index) && pinned(index)) (pins ??= []).push(index);
    }
    if (pins) state = { ...state, window: reveal(state.window, pins) };
  }
  stateRef.current = state;
  const { window, windowed } = state;
  const placeholders = hasPlaceholders(window, count);

  const mount = React.useCallback((indexes: number[]) => {
    const current = stateRef.current;
    const next = reveal(current.window, indexes);
    if (next === current.window) return;
    stateRef.current = { ...current, window: next };
    repaint();
  }, []);

  // Before the first paint of a newly opened list: mount what already lies near the viewport, so a conversation whose
  // newest groups are short does not show empty boxes for a frame. Declared after the list's own layout effect (which has
  // put the scroll position at the end by now); scrolling from here on is the observer's business.
  React.useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !hasPlaceholders(stateRef.current.window, stateRef.current.count)) return;
    const view = el.getBoundingClientRect();
    const groups = Array.from(el.querySelectorAll(UNMOUNTED_GROUPS), (group) => {
      const rect = group.getBoundingClientRect();
      return { index: indexOf(group), top: rect.top, bottom: rect.bottom };
    });
    const near = groupsNear(groups, view, view.height * MOUNT_MARGIN_VIEWPORTS);
    if (near.length) mount(near);
  }, [scrollRef, mount, state.key, placeholders]);

  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el || !placeholders || !supported()) return;
    const observer = new IntersectionObserver((entries) => {
      const near = entries.filter((entry) => entry.isIntersecting && entry.target.hasAttribute(UNMOUNTED_ATTRIBUTE)).map((entry) => indexOf(entry.target));
      if (near.length) mount(near);
    }, { root: el, rootMargin: `${MOUNT_MARGIN_VIEWPORTS * 100}% 0px` });
    el.querySelectorAll(UNMOUNTED_GROUPS).forEach((group) => observer.observe(group));
    return () => observer.disconnect();
    // The window object changes exactly when the set of unmounted groups does.
  }, [scrollRef, mount, window, placeholders]);

  const measured = React.useCallback((group: Element, height: number, listWidth: number) => {
    if (!conversationRef.current || group.hasAttribute(UNMOUNTED_ATTRIBUTE)) return;
    const index = indexOf(group);
    if (Number.isInteger(index)) book.current!.remember(conversationRef.current, listWidth, index, height);
  }, []);

  let width: number | undefined;
  return {
    windowed,
    isMounted: (index) => isMounted(window, index),
    heightOf: (index) => book.current!.heightOf(conversation, width ??= scrollRef.current?.offsetWidth ?? 0, index),
    measured,
  };
}
