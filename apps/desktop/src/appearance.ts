/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { nativeTheme, type BrowserWindow } from "electron";

export const APPEARANCE_VALUES = ["system", "light", "dark"] as const;
export type Appearance = typeof APPEARANCE_VALUES[number];

/** Page colour and the colour of the OS window buttons drawn over the title bar, per scheme (matches shared/theme.css). */
export function windowColors(dark: boolean): { background: string; symbol: string } {
  return dark ? { background: "#181818", symbol: "#b0b0b0" } : { background: "#fefefd", symbol: "#5c5c5e" };
}

/** Paints the native parts of the window (background, title bar buttons) for the current scheme. */
export function paintWindow(window: Pick<BrowserWindow, "isDestroyed" | "setBackgroundColor" | "setTitleBarOverlay"> | undefined): void {
  if (!window || window.isDestroyed()) return;
  const colors = windowColors(nativeTheme.shouldUseDarkColors);
  window.setBackgroundColor(colors.background);
  // Only Windows and Linux draw an overlay; macOS throws for windows without one.
  if (process.platform !== "darwin") {
    try { window.setTitleBarOverlay({ color: colors.background, symbolColor: colors.symbol, height: 45 }); } catch { /* no overlay */ }
  }
}

/** The renderer's Appearance setting also drives native UI (menus, dialogs) through nativeTheme. */
export function applyAppearance(value: Appearance, window: () => BrowserWindow | undefined): void {
  if (nativeTheme.themeSource !== value) nativeTheme.themeSource = value;
  paintWindow(window());
}

/** Follows OS light/dark switches while the setting is "system". */
export function watchAppearance(window: () => BrowserWindow | undefined): () => void {
  const onUpdated = () => paintWindow(window());
  nativeTheme.on("updated", onUpdated);
  return () => { nativeTheme.off("updated", onUpdated); };
}
