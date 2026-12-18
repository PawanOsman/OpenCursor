/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { app, clipboard, dialog, shell } from "electron";
import * as fs from "node:fs/promises";
import * as nodePath from "node:path";
import { DESKTOP_LIMITS } from "@opencursor/ui/shared/desktopApi";
import type { FolderStore } from "./folderStore";
import { fail, handle, isPlainLocalPath, oneOf, opts, optStr, resolveInside, resolveRoot, str, type IpcHost } from "./ipcCommon";
import { nativeDialogAllowed } from "./web/nativeDialogs";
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

const FILE_ACTIONS = ["open", "reveal", "save"] as const;
const LAUNCHABLE = new Set([".exe", ".com", ".bat", ".cmd", ".ps1", ".psm1", ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh", ".msi", ".msp", ".scr", ".pif", ".lnk", ".url", ".reg", ".hta", ".cpl", ".jar", ".sh", ".bash", ".command", ".app", ".appimage", ".desktop", ".dmg", ".pkg", ".py", ".pyw", ".rb", ".pl", ".php", ".dll", ".sys", ".docm", ".xlsm", ".pptm", ".chm"]);
/** Files the OS would run (or that carry macros) instead of just showing. */
export function isLaunchable(file: string): boolean { return LAUNCHABLE.has(nodePath.extname(file).toLowerCase()) || nodePath.extname(file) === ""; }
/**
 * The only kinds of file "Open" hands to the operating system: documents and media whose usual program just shows them. Everything
 * else (programs, scripts an interpreter would run, installers, shortcuts, disk images, macro-enabled and legacy office files, web
 * pages and other markup a browser would run script from, and any type not listed) is shown in the file manager instead. A list of
 * what is safe cannot miss a dangerous type the way a list of what is dangerous did.
 */
const VIEWABLE = new Set([
  // Text and data.
  ".txt", ".text", ".md", ".markdown", ".log", ".json", ".jsonc", ".jsonl", ".ndjson", ".csv", ".tsv", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".diff", ".patch",
  // Source code that no interpreter is registered to run on open (so no .js, .py, .sh, .ps1, .bat and the like).
  ".ts", ".tsx", ".jsx", ".css", ".scss", ".sass", ".less", ".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".cs", ".java", ".kt", ".go", ".rs", ".swift", ".sql", ".graphql", ".proto", ".vue", ".svelte",
  // Documents.
  ".pdf", ".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp",
  // Images (not .svg: it can carry script).
  ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".ico", ".tif", ".tiff", ".avif", ".heic",
  // Audio and video.
  ".mp3", ".wav", ".ogg", ".oga", ".flac", ".m4a", ".aac", ".opus", ".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi",
]);
/** True for a file "Open" may hand to the operating system (see VIEWABLE). The name is compared exactly as the OS will read it. */
export function isViewable(file: string): boolean { return VIEWABLE.has(nodePath.extname(file).toLowerCase()); }
/**
 * Why a path from the model is refused before the file system is touched, or undefined when it is fine: it must be a plain absolute
 * path on a local volume (no UNC or device form, which would connect to another machine) and, on Windows, name no alternate data stream.
 */
export function fileActionPathProblem(file: string, win = process.platform === "win32"): string | undefined {
  if (!isPlainLocalPath(file, win)) return "Expected a full path to a file on this computer";
  if (win && file.slice(2).includes(":")) return "Expected a full path to a file on this computer";
  return undefined;
}
const REFUSED_OPEN = "Programs and scripts are not opened from here. It was shown in the file manager instead.";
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
  handle(host, "desktop:system:fileAction", async (_event, raw) => {
    const o = opts(raw);
    const file = str(o.path, "path", 4096);
    const action = oneOf(o.action, "action", FILE_ACTIONS);
    // The path comes from model output: it is checked as text first, so a network or device path never reaches the file system.
    const problem = fileActionPathProblem(file);
    if (problem) fail("BAD_PATH", problem);
    // Links are followed once, here; what is checked below is the file that would really be opened or copied.
    const real = await fs.realpath(file).catch(() => fail("NOT_FOUND", "This file no longer exists."));
    const info = await fs.stat(real).catch(() => fail("NOT_FOUND", "This file no longer exists."));
    if (!info.isFile()) fail("NOT_A_FILE", "Not a file");
    if (action === "reveal") { shell.showItemInFolder(file); return {}; }
    if (action === "open") {
      // A file chosen by an agent must never be launched: only document and media types are opened, and only where the path really leads
      // (a link named notes.txt that points at a program, or at another machine, is shown in the file manager like the program itself).
      if (fileActionPathProblem(real) || !isViewable(real) || !isViewable(file)) { shell.showItemInFolder(file); return { refused: REFUSED_OPEN }; }
      const error = await shell.openPath(real);
      if (error) fail("INTERNAL", "Could not open the file");
      return {};
    }
    // The Save dialog opens on this computer's screen: while a browser has the app it counts as cancelled, like every other OS dialog.
    if (!nativeDialogAllowed("Saving a copy of a file")) return {};
    const result = await dialog.showSaveDialog(host.window(), { defaultPath: nodePath.join(app.getPath("downloads"), nodePath.basename(file)) });
    if (result.canceled || !result.filePath) return {};
    await fs.copyFile(real, result.filePath);
    return { saved: result.filePath };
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
