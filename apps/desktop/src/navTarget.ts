/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Mouse side buttons / swipes: which history should a back or forward request step?
//
// Rule (documented once, used by navButtons.ts):
//   1. A browser pane page wins when the pointer is over that pane (hovered), or when the pane has keyboard focus and
//      the pointer is not inside the window at all - AND that page can step in the requested direction.
//   2. Everything else steps the app's own history (the title-bar back/forward over visited conversations).
// A pane with nothing to go back to hands the request to the app instead of swallowing it.

export type NavDelta = -1 | 1;
export type NavTarget = "pane" | "app";

/** Windows WM_APPCOMMAND names Electron reports on BrowserWindow 'app-command'. */
export function deltaForAppCommand(command: string): NavDelta | undefined {
  return command === "browser-backward" ? -1 : command === "browser-forward" ? 1 : undefined;
}

/** macOS 'swipe' directions. Same convention as Chromium: a swipe to the left goes back, to the right goes forward. */
export function deltaForSwipe(direction: string): NavDelta | undefined {
  return direction === "left" ? -1 : direction === "right" ? 1 : undefined;
}

export interface NavContext {
  /** The pointer is over the visible browser pane. */
  paneHovered: boolean;
  /** The browser pane page has keyboard focus. */
  paneFocused: boolean;
  /** The pointer is inside the window's content area. */
  pointerInWindow: boolean;
  /** The pane's page can step in the requested direction. */
  paneCanStep: boolean;
}

export function resolveNavTarget(context: NavContext): NavTarget {
  const paneTargeted = context.paneHovered || (context.paneFocused && !context.pointerInWindow);
  return paneTargeted && context.paneCanStep ? "pane" : "app";
}

export interface Rect { x: number; y: number; width: number; height: number }
export const rectContains = (rect: Rect, point: { x: number; y: number }) =>
  point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height;
