/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Wires the mouse's back/forward side buttons (and the macOS swipe) to the right history; the rule lives in navTarget.ts.
import { screen, type BrowserWindow } from "electron";
import { allBrowserViews } from "./browserApi";
import { deltaForAppCommand, deltaForSwipe, rectContains, resolveNavTarget, type NavDelta } from "./navTarget";

/** Steps the browser pane or tells the window's UI to step the app history. Returns who handled it. */
export function stepNavigation(win: BrowserWindow, delta: NavDelta): "pane" | "app" {
  const content = win.getContentBounds();
  const cursor = screen.getCursorScreenPoint();
  const inside = rectContains(content, cursor);
  const local = { x: cursor.x - content.x, y: cursor.y - content.y };
  const views = allBrowserViews().filter(v => v.visible && !v.parked && v.owner === win.webContents.id);
  // Later views are stacked above earlier ones, so the topmost one under the pointer is the last match.
  const hovered = inside ? [...views].reverse().find(v => rectContains(v.view.getBounds(), local)) : undefined;
  const focused = inside && hovered ? undefined : views.find(v => v.view.webContents.isFocused());
  const view = hovered ?? focused;
  const history = view?.view.webContents.navigationHistory;
  const target = resolveNavTarget({
    paneHovered: !!hovered, paneFocused: !!focused, pointerInWindow: inside,
    paneCanStep: !!history && (delta < 0 ? history.canGoBack() : history.canGoForward()),
  });
  if (target === "pane" && history) { if (delta < 0) history.goBack(); else history.goForward(); return "pane"; }
  if (!win.isDestroyed()) win.webContents.send("desktop:nav-step", delta);
  return "app";
}

/** Windows delivers the side buttons as 'app-command'; macOS two-finger swipes arrive as 'swipe'. */
export function registerNavButtons(win: BrowserWindow): void {
  win.on("app-command", (event, command) => {
    const delta = deltaForAppCommand(command);
    if (delta === undefined) return;
    event.preventDefault();
    stepNavigation(win, delta);
  });
  win.on("swipe", (_event, direction) => {
    const delta = deltaForSwipe(direction);
    if (delta !== undefined) stepNavigation(win, delta);
  });
}
