/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The folder picker of the web view: a browser cannot show the computer's OS folder dialog, so it lists folders through this.
// Only directory names are returned (no files, no contents), and only for plain local paths.
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { FolderBrowseResult } from "@opencursor/ui/shared/desktopApi";

export const MAX_BROWSE_ENTRIES = 2000;
const HIDDEN_WINDOWS = new Set(["$recycle.bin", "system volume information", "$windows.~bt", "$windows.~ws", "config.msi", "recovery"]);

export interface BrowseOptions {
  platform?: NodeJS.Platform;
  home?: string;
  /** Returns the drive roots that exist (Windows). */
  drives?(): Promise<string[]>;
}

export function isBrowsablePath(value: unknown, platform: NodeJS.Platform = process.platform): value is string {
  if (typeof value !== "string" || !value || value.length > 4096 || value.includes("\0")) return false;
  const p = platform === "win32" ? path.win32 : path.posix;
  if (!p.isAbsolute(value)) return false;
  // UNC and device paths (\\server\share, \\?\...) are not offered: they can reach other machines.
  if (platform === "win32" && /^[\\/]{2}/.test(value)) return false;
  return true;
}

async function windowsDrives(): Promise<string[]> {
  const letters = "CDEFGHIJKLMNOPQRSTUVWXYZAB".split("");
  const found = await Promise.all(letters.map(async letter => {
    const root = `${letter}:\\`;
    return (await fs.stat(root).catch(() => undefined))?.isDirectory() ? root : undefined;
  }));
  return found.filter((root): root is string => !!root).sort();
}

export async function browseFolders(target: unknown, fallback: string | undefined, options: BrowseOptions = {}): Promise<FolderBrowseResult> {
  const platform = options.platform ?? process.platform;
  const p = platform === "win32" ? path.win32 : path.posix;
  const home = options.home ?? os.homedir();
  const requested = target === undefined || target === null || target === "" ? (fallback ?? home) : target;
  if (!isBrowsablePath(requested, platform)) throw new Error("[BAD_ARGUMENT] Enter a full folder path.");
  const real = await fs.realpath(requested).catch(() => { throw new Error("[NOT_FOUND] That folder does not exist."); });
  const dir = await fs.opendir(real).catch(error => {
    const code = (error as NodeJS.ErrnoException).code;
    throw new Error(code === "ENOTDIR" ? "[NOT_A_DIRECTORY] That is a file, not a folder." : code === "EACCES" || code === "EPERM" ? "[ACCESS_DENIED] This folder cannot be opened." : "[NOT_FOUND] That folder does not exist.");
  });
  const entries: { name: string; path: string }[] = [];
  let truncated = false;
  try {
    for await (const entry of dir) {
      const name = entry.name;
      if (name.startsWith(".") || (platform === "win32" && HIDDEN_WINDOWS.has(name.toLowerCase()))) continue;
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) isDir = !!(await fs.stat(p.join(real, name)).catch(() => undefined))?.isDirectory();
      if (!isDir) continue;
      if (entries.length >= MAX_BROWSE_ENTRIES) { truncated = true; break; }
      entries.push({ name, path: p.join(real, name) });
    }
  } finally { await dir.close().catch(() => undefined); }
  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
  const parent = p.dirname(real);
  const drives = platform === "win32" ? await (options.drives ?? windowsDrives)() : ["/"];
  const roots = [{ name: "Home", path: home }, ...drives.filter(drive => drive !== home).map(drive => ({ name: drive, path: drive }))];
  return {
    path: real,
    ...(parent !== real ? { parent } : {}),
    entries, truncated, roots,
    sep: p.sep,
  };
}
