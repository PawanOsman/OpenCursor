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
