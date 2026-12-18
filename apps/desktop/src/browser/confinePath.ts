/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// A path a tool may write to must stay inside the allowed folders after symlinks and junctions are resolved, not just in its text.
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isPlainLocalPath } from "../guard";

const inside = (parent: string, child: string): boolean => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return !!rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

/**
 * Resolves the folder the file will be written to (it must exist) and checks the real location against the real allowed roots.
 * Returns the real target path, or undefined when it leads outside every root, or when the target itself is a link.
 */
export async function confineRealPath(target: string, roots: readonly string[]): Promise<string | undefined> {
  let realParent: string;
  try { realParent = await fs.realpath(path.dirname(target)); } catch { return undefined; }
  const real = path.join(realParent, path.basename(target));
  const linked = await fs.lstat(target).then(stat => stat.isSymbolicLink(), () => false);
  if (linked) return undefined;
  for (const root of roots) {
    const realRoot = await fs.realpath(root).catch(() => undefined);
    if (realRoot && inside(realRoot, real)) return real;
  }
  return undefined;
}

export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

/**
 * Checks a file the agent wants to put into a page's file input. The path comes from model output, so it must be a plain local path
 * (no UNC or device form, no alternate data stream) and, after links are followed, a file inside one of `roots` (the workspace folder,
 * its git worktrees, the downloads folders). Anything else on the disk (keys, browser profiles, documents) is refused, whatever the
 * approval policy says. Returns the real path to hand to the page, or a problem written for the model to read.
 */
export async function resolveUploadPath(raw: string, roots: readonly string[], win = process.platform === "win32"): Promise<{ path: string } | { problem: string }> {
  const plain = (value: string) => isPlainLocalPath(value, win) && !(win && value.slice(2).includes(":"));
  if (!plain(raw)) return { problem: `upload path must be a full path to a file on a local drive (network, device and relative paths are refused): ${raw}` };
  let real: string;
  try { real = await fs.realpath(raw); } catch { return { problem: `file not found: ${raw}` }; }
  if (!plain(real)) return { problem: `${raw} leads to a network or device location, which upload_file does not read` };
  const allowed: string[] = [];
  for (const root of roots) {
    if (!root || !isPlainLocalPath(root, win)) continue;
    const realRoot = await fs.realpath(root).catch(() => undefined);
    if (realRoot) allowed.push(realRoot);
  }
  if (!allowed.some(root => inside(root, real))) {
    return { problem: `upload_file only reads files inside the workspace folder or the Downloads folder, and ${raw} is outside them${real !== raw ? " (after following links)" : ""}. Do not retry with another path to the same file: ask the user to copy it into the workspace or Downloads if it should be uploaded.` };
  }
  const stat = await fs.stat(real).catch(() => undefined);
  if (!stat) return { problem: `file not found: ${raw}` };
  if (!stat.isFile()) return { problem: `${raw} is not a file` };
  if (stat.size > MAX_UPLOAD_BYTES) return { problem: `${raw} is larger than 200 MB` };
  return { path: real };
}
