/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Chromium switches that can only be set before the app is ready (DNS overrides, disk cache size).
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import type { App } from "electron";
import { readStartupSwitches } from "./settingsStore";

/**
 * Is this process running with administrator / root rights? Synchronous, because the switches below are applied before the app is ready
 * (main.ts only learns its elevation later, asynchronously). Any doubt counts as elevated.
 */
export function processIsElevatedSync(): boolean {
  if (process.platform !== "win32") return process.getuid?.() === 0;
  try {
    const whoami = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "whoami.exe");
    const groups = execFileSync(whoami, ["/groups", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true, timeout: 5000 });
    // High (S-1-16-12288) and System (S-1-16-16384) integrity levels: an unelevated token has Medium or lower.
    return /S-1-16-(?:12288|16384|20480)\b/.test(groups);
  } catch { return true; }
}

/**
 * Reads <userData>/browser/startup.json (mirrored from the settings) and applies it. Call after the data root is applied, before ready.
 * An elevated process ignores the file: any unelevated program of the same user can write it, and it can redirect host names (DNS overrides).
 */
export function applyBrowserStartupSwitches(app: App, isElevated: () => boolean = processIsElevatedSync): void {
  try {
    const sw = readStartupSwitches(path.join(app.getPath("userData"), "browser"));
    if (!sw || (!sw.hostResolverRules && !(sw.diskCacheSizeBytes > 0))) return;
    if (isElevated()) { console.warn("Ignoring the browser startup settings (startup.json): this process is elevated."); return; }
    if (sw.hostResolverRules) app.commandLine.appendSwitch("host-resolver-rules", sw.hostResolverRules);
    if (sw.diskCacheSizeBytes > 0) app.commandLine.appendSwitch("disk-cache-size", String(sw.diskCacheSizeBytes));
  } catch (error) { console.warn("could not apply browser startup settings", error); }
}
