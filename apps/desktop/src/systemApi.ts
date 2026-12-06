/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { clipboard, shell } from "electron";
import { DESKTOP_LIMITS } from "@opencursor/ui/shared/desktopApi";
import type { FolderStore } from "./folderStore";
import { fail, handle, oneOf, opts, optStr, resolveInside, resolveRoot, str, type IpcHost } from "./ipcCommon";
import { isAllowedUrl } from "./browserPolicy";
import { APPEARANCE_VALUES } from "./appearance";

export interface SystemHooks {
  folders: FolderStore;
  /** Called after the zoom factor changed (native browser views are scaled by it). */
  onZoom?(): void;
  /** Called with the renderer's Appearance setting (system, light or dark). */
  onAppearance?(value: typeof APPEARANCE_VALUES[number]): void;
  /** Called with the Hardware acceleration setting; it applies from the next start. */
  onHardwareAcceleration?(enabled: boolean): void;
  /** Called with the Check for updates setting; it applies immediately. */
  onUpdateChecks?(enabled: boolean): void;
  /** Answers the window's update check. */
  checkForUpdate?(): Promise<unknown>;
}

const EDIT_ACTIONS = ["undo", "redo", "cut", "copy", "paste", "selectAll"] as const;
const ZOOM_ACTIONS = ["in", "out", "reset"] as const;
const WINDOW_ACTIONS = ["minimize", "maximize", "close"] as const;

/** The subset of BrowserWindow the Window menu drives (so tests need no Electron window). */
export interface WindowControls { minimize(): void; maximize(): void; unmaximize(): void; isMaximized(): boolean; close(): void }

/** Minimize / maximize-or-restore / close the app's own window. Never opens a window. */
export function applyWindowAction(win: WindowControls, action: typeof WINDOW_ACTIONS[number]): { maximized: boolean } {
  if (action === "minimize") win.minimize();
  else if (action === "maximize") { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
  else win.close();
  return { maximized: action === "close" ? false : win.isMaximized() };
}

export function nextZoom(current: number, action: typeof ZOOM_ACTIONS[number]): number {
  if (action === "reset") return 1;
  const next = current + (action === "in" ? 0.1 : -0.1);
  return Math.round(Math.max(0.5, Math.min(2, next)) * 100) / 100;
}

export function registerSystemApi(host: IpcHost, hooks: SystemHooks): void {
  handle(host, "desktop:folders:recent", () => hooks.folders.recent());
  handle(host, "desktop:folders:forget", (_event, folder) => hooks.folders.forget(str(folder, "path")));

  handle(host, "desktop:system:reveal", async (_event, raw) => {
    const o = opts(raw);
    const root = await resolveRoot(host, o.root);
    const target = await resolveInside(root, optStr(o.path, "path") ?? "");
    if (!target.rel) { const error = await shell.openPath(target.abs); if (error) fail("INTERNAL", "Could not open the folder"); return; }
    shell.showItemInFolder(target.abs);
  });
  handle(host, "desktop:system:openExternal", async (_event, url) => {
    const value = str(url, "url", DESKTOP_LIMITS.browserUrlChars);
    if (!isAllowedUrl(value)) fail("BLOCKED_URL", "Only http and https addresses can be opened");
    await shell.openExternal(new URL(value).href);
  });
  handle(host, "desktop:system:copyText", (_event, text) => { clipboard.writeText(str(text, "text", DESKTOP_LIMITS.clipboardChars)); });
  handle(host, "desktop:system:edit", (_event, action) => {
    const wc = host.window().webContents;
    wc[oneOf(action, "action", EDIT_ACTIONS)]();
  });
  handle(host, "desktop:system:zoom", (_event, action) => {
    const wc = host.window().webContents;
    const factor = nextZoom(wc.getZoomFactor(), oneOf(action, "action", ZOOM_ACTIONS));
    wc.setZoomFactor(factor);
    hooks.onZoom?.();
    return factor;
  });
  handle(host, "desktop:system:appearance", (_event, value) => { hooks.onAppearance?.(oneOf(value, "appearance", APPEARANCE_VALUES)); });
  handle(host, "desktop:system:hardwareAcceleration", (_event, value) => {
    if (typeof value !== "boolean") fail("BAD_ARGUMENT", "hardwareAcceleration must be true or false");
    hooks.onHardwareAcceleration?.(value);
  });
  handle(host, "desktop:system:updateChecks", (_event, value) => {
    if (typeof value !== "boolean") fail("BAD_ARGUMENT", "updateChecks must be true or false");
    hooks.onUpdateChecks?.(value);
  });
  handle(host, "desktop:update:check", () => hooks.checkForUpdate?.());
  handle(host, "desktop:system:window", (_event, action) => applyWindowAction(host.window(), oneOf(action, "action", WINDOW_ACTIONS)));
  handle(host, "desktop:system:fullscreen", () => {
    const win = host.window();
    const next = !win.isFullScreen();
    win.setFullScreen(next);
    return next;
  });
}
