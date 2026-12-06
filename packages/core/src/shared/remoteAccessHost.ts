/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Settings > Remote access (OpenCursor Desktop only): the desktop app registers its web-access controller here, and the
// settings panel forwards the page's remoteAccessRpc requests to it. Outside the desktop app nothing is registered.

export interface RemoteAccessStatus {
  /** Web access is switched on (the app serves the web view while it runs). */
  enabled: boolean;
  /** The local server is listening. */
  running: boolean;
  port: number;
  /** http://127.0.0.1:<port> while running. */
  localUrl?: string;
  error?: string;
  tunnel: { enabled: boolean; state: "stopped" | "starting" | "running" | "error"; url?: string; error?: string };
  cloudflared: { path?: string; configuredPath?: string; version?: string };
  /** Signed-in browsers. */
  sessions: number;
  /** Open browser connections right now. */
  connections: number;
  /** Where the app is in use: this desktop window or a browser. */
  inUse: { kind: "desktop" | "browser"; label?: string };
}

export type RemoteAccessOp =
  | "status" | "setEnabled" | "setPort" | "setTunnel" | "setCloudflaredPath"
  | "revealToken" | "regenerateToken" | "signOutAll" | "useDesktop";

export interface RemoteAccessHost {
  rpc(op: RemoteAccessOp, args: unknown): Promise<unknown>;
}

let current: RemoteAccessHost | undefined;
export function setRemoteAccessHost(host: RemoteAccessHost | undefined): void { current = host; }
export function getRemoteAccessHost(): RemoteAccessHost | undefined { return current; }
