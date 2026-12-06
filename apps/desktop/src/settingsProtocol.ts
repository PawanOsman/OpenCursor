/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";

// The settings dialog is an iframe inside the privileged chat window (which has the window.desktop bridge). Two pages in the same
// directory on file: share one origin only in the sense that matters for scripting: the frame could read parent.document and call
// parent.desktop.*. Serving the settings page from its own scheme gives the frame a different origin, so the browser blocks every
// cross-frame DOM access and the only way across is postMessage, which the dialog validates.

export const SETTINGS_SCHEME = "oc-settings";
export const SETTINGS_ORIGIN = `${SETTINGS_SCHEME}://app`;
export const SETTINGS_URL = `${SETTINGS_ORIGIN}/settings.html`;

const ASSETS: Readonly<Record<string, string>> = {
  "settings.html": "text/html; charset=utf-8",
  "settings.js": "text/javascript; charset=utf-8",
  "settings-shim.js": "text/javascript; charset=utf-8",
  "settings.css": "text/css; charset=utf-8",
  "theme.css": "text/css; charset=utf-8",
  "icon.png": "image/png",
};

/** Maps a request URL to one of the few files the settings page needs; anything else (the chat page, other files, traversal) is undefined. */
export function resolveSettingsAsset(rawUrl: string): { file: string; mime: string } | undefined {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return undefined; }
  if (url.protocol !== `${SETTINGS_SCHEME}:` || url.hostname !== "app" || url.username || url.password || url.port) return undefined;
  const name = url.pathname.replace(/^\//, "");
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(name) || !Object.prototype.hasOwnProperty.call(ASSETS, name)) return undefined;
  return { file: name, mime: ASSETS[name] };
}

export interface ProtocolLike {
  handle(scheme: string, handler: (request: { url: string; method: string }) => Response | Promise<Response>): void;
}

/** Serves the settings page assets from `dir` (the app's dist folder). */
export function registerSettingsProtocol(protocol: ProtocolLike, dir: string): void {
  protocol.handle(SETTINGS_SCHEME, async request => {
    const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
    if (request.method !== "GET") return new Response(null, { status: 405, headers });
    const asset = resolveSettingsAsset(request.url);
    if (!asset) return new Response(null, { status: 404, headers });
    try {
      const data = await fs.readFile(path.join(dir, asset.file));
      return new Response(new Uint8Array(data), { status: 200, headers: { ...headers, "content-type": asset.mime } });
    } catch { return new Response(null, { status: 404, headers }); }
  });
}

/** Navigation guard for frames: the only frame in the app is the settings dialog, pinned to its own page. */
export function allowFrameNavigation(url: string, isMainFrame: boolean): boolean {
  return isMainFrame || url === SETTINGS_URL;
}
