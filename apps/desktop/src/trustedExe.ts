/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Programs the app starts by bare name ("git", "powershell.exe") are looked up by the OS, and on Windows that lookup can start in
// the current folder: a git.exe sitting in a repository would run. That is harmless for a normal user's own folders but not when the
// app runs as administrator, so an elevated app resolves each name once at startup against PATH only (never the working folder,
// never a relative PATH entry) and uses the absolute result from then on.
import { statSync } from "node:fs";
import * as path from "node:path";

export interface ResolveOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  platform?: NodeJS.Platform;
  isFile?(file: string): boolean;
}

const defaultIsFile = (file: string): boolean => { try { return statSync(file).isFile(); } catch { return false; } };

/** `name` found on PATH as an absolute path, skipping the current folder and relative entries; undefined when not found. */
export function resolveOnPath(name: string, options: ResolveOptions = {}): string | undefined {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFile = options.isFile ?? defaultIsFile;
  const sep = platform === "win32" ? ";" : ":";
  const p = platform === "win32" ? path.win32 : path.posix;
  const cwd = p.resolve(options.cwd ?? process.cwd());
  const same = (a: string, b: string) => platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (p.isAbsolute(name) || /[\/]/.test(name)) return isFile(name) ? name : undefined;
  const exts = platform === "win32" && !p.extname(name) ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  for (const raw of (env.PATH ?? env.Path ?? "").split(sep)) {
    const dir = raw.trim().replace(/^"|"$/g, "");
    if (!dir || !p.isAbsolute(dir) || same(p.resolve(dir), cwd)) continue;
    for (const ext of exts) {
      const candidate = p.join(dir, name + ext.toLowerCase());
      if (isFile(candidate)) return candidate;
    }
  }
  return undefined;
}

let elevated = false;
const resolved = new Map<string, string>();

/** Call once at startup. When elevated, resolves `names` to absolute paths; otherwise names pass through unchanged. */
export function initTrustedExecutables(isElevated: boolean, names: readonly string[], options: ResolveOptions = {}): void {
  elevated = isElevated;
  resolved.clear();
  if (!isElevated) return;
  for (const name of names) {
    const found = resolveOnPath(name, options);
    if (found) resolved.set(name.toLowerCase(), found);
  }
}

/** The program to start for `name`: its absolute path when the app is elevated and it was resolved at startup. */
export function trustedExe(name: string): string {
  if (!elevated) return name;
  return resolved.get(name.toLowerCase()) ?? name;
}
