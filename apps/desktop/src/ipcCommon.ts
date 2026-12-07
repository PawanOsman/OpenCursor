/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { fail, normalizeError, resolveRootFor } from "./guard";

export * from "./guard";

export interface IpcHost {
  window(): BrowserWindow;
  workspace(): string | undefined;
  isElevated(): boolean;
  /** Throws unless the event comes from a trusted OpenCursor page. */
  validSender(event: IpcMainEvent | IpcMainInvokeEvent): void;
  /** Sends to the main window only (never broadcast to the settings window). */
  send(channel: string, payload: unknown): void;
  /** True when the call came from a signed-in browser rather than the desktop window. Unset in tests: every caller is the window. */
  fromRemote?(event: IpcMainEvent | IpcMainInvokeEvent): boolean;
}

/** Desktop APIs belong to the main chat window; the settings window shares the preload but gets nothing. */
export function assertMainWindow(host: IpcHost, event: IpcMainEvent | IpcMainInvokeEvent): void {
  host.validSender(event);
  const window = host.window();
  if (window.isDestroyed() || event.sender !== window.webContents) fail("BAD_ARGUMENT", "This window cannot use the desktop API");
}

export function handle(host: IpcHost, channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, async (event, ...args: unknown[]) => {
    assertMainWindow(host, event);
    try { return await fn(event, ...args); }
    catch (error) {
      const normalized = normalizeError(error);
      if (normalized.message.startsWith("[INTERNAL]")) console.error(`desktop IPC ${channel} failed`, error);
      throw normalized;
    }
  });
}

/** Fire-and-forget channel: never throws into Electron. */
export function listen(host: IpcHost, channel: string, fn: (event: IpcMainEvent, ...args: unknown[]) => void): void {
  ipcMain.on(channel, (event, ...args: unknown[]) => {
    try { assertMainWindow(host, event); fn(event, ...args); }
    catch (error) { console.error(`desktop IPC ${channel} rejected`, error instanceof Error ? error.message : error); }
  });
}

/** The working folder, or (when `raw` is given) one of its git worktrees; returns the real path. */
export function resolveRoot(host: IpcHost, raw: unknown): Promise<string> {
  return resolveRootFor(host.workspace(), raw);
}
