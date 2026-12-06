/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { WebviewApi } from "./protocol";
import { createDesktopApi, limitedSubscribe } from "./desktopApiFactory";

/** Electron prefixes handler errors; keep only the "[CODE] message" text the main process wrote. */
async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  try { return await ipcRenderer.invoke(channel, ...args) as T; }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, ""));
  }
}
const post = (channel: string, ...args: unknown[]) => ipcRenderer.send(channel, ...args);
const subscribe = limitedSubscribe((channel, listener) => {
  const handler = (_event: IpcRendererEvent, payload: unknown) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => { ipcRenderer.removeListener(channel, handler); };
});

const api = createDesktopApi({ call, post, subscribe });
let state: unknown;
let acquired = false;
const webview: WebviewApi = {
  postMessage: message => ipcRenderer.send("webview:message", message),
  getState: <T>() => state as T | undefined,
  setState: value => { state = value; },
};
contextBridge.exposeInMainWorld("desktop", api);
contextBridge.exposeInMainWorld("acquireVsCodeApi", () => {
  if (acquired) throw new Error("The webview API can only be acquired once.");
  acquired = true;
  return webview;
});
// Mouse side buttons / swipes the main process routed to the app history (-1 back, 1 forward); see navTarget.ts.
ipcRenderer.on("desktop:nav-step", (_event, delta: unknown) => {
  if (delta === -1 || delta === 1) window.dispatchEvent(new MessageEvent("dk-nav-step", { data: delta }));
});
ipcRenderer.on("webview:message", (_event, message: unknown) => {
  window.dispatchEvent(new MessageEvent("message", { data: message }));
});
