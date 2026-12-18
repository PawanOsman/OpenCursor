/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Back/forward over the conversations visited in this window (memory only).
import * as React from "react";

/** "" stands for a new, unsaved chat. */
export interface NavState { stack: string[]; index: number }

export const NAV_LIMIT = 100;
export const emptyNav: NavState = { stack: [], index: -1 };

/** Records a visit; a visit after going back drops the forward entries. Consecutive duplicates are ignored. */
export function recordVisit(state: NavState, key: string): NavState {
  if (state.stack[state.index] === key) return state;
  let stack = [...state.stack.slice(0, state.index + 1), key];
  if (stack.length > NAV_LIMIT) stack = stack.slice(stack.length - NAV_LIMIT);
  return { stack, index: stack.length - 1 };
}

/** Steps `delta` entries, skipping conversations that no longer exist. Returns the target key too. */
export function stepNav(state: NavState, delta: -1 | 1, exists: (key: string) => boolean): { state: NavState; target?: string } {
  let at = state.index + delta;
  while (at >= 0 && at < state.stack.length && state.stack[at] !== "" && !exists(state.stack[at])) at += delta;
  if (at < 0 || at >= state.stack.length) return { state };
  return { state: { ...state, index: at }, target: state.stack[at] };
}

export const canStep = (state: NavState, delta: -1 | 1, exists: (key: string) => boolean) => stepNav(state, delta, exists).target !== undefined;

export interface NavHistory {
  canBack: boolean;
  canForward: boolean;
  back(): void;
  forward(): void;
}

/** Follows the active conversation and replays earlier ones through `go` ("" = new chat). */
export function useNavHistory(activeId: string | undefined, knownIds: readonly string[], go: (key: string) => void): NavHistory {
  const [nav, setNav] = React.useState<NavState>(() => recordVisit(emptyNav, activeId ?? ""));
  const pending = React.useRef<string | null>(null);
  const ids = React.useMemo(() => new Set(knownIds), [knownIds]);
  const exists = React.useCallback((key: string) => ids.has(key), [ids]);
  const key = activeId ?? "";
  React.useEffect(() => {
    // A visit we caused by stepping is already in the stack at the right index. A step that never
    // arrived (the conversation could not be opened) must not swallow the next real visit.
    const expected = pending.current;
    pending.current = null;
    if (expected === key) return;
    setNav(previous => recordVisit(previous, key));
  }, [key]);
  const step = (delta: -1 | 1) => {
    const result = stepNav(nav, delta, exists);
    if (result.target === undefined) return;
    pending.current = result.target === key ? null : result.target;
    setNav(result.state);
    if (result.target !== key) go(result.target);
  };
  // One object per answer, with callbacks that never change: memoised chrome does not render again on every streamed frame.
  const stepRef = React.useRef(step);
  stepRef.current = step;
  const canBack = canStep(nav, -1, exists), canForward = canStep(nav, 1, exists);
  return React.useMemo(() => ({ canBack, canForward, back: () => stepRef.current(-1), forward: () => stepRef.current(1) }), [canBack, canForward]);
}
