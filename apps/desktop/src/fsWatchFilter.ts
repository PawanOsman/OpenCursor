/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Raw recursive fs.watch events -> a small stream of create/change/delete notifications.
//  - Paths inside dependency/build trees are dropped before anything touches the disk.
//  - Events for one path inside a short window collapse into one (a save is often change+rename+rename).
//  - A rename of a path that is already known to exist is reported as a change, not a create, so
//    an atomic-save editor does not invalidate the workspace file listing on every save.

import { IGNORE } from "@opencursor/core/agent/tools/ignore";

const EXTRA_IGNORED = new Set([".terraform", ".svelte-kit", ".angular", "storybook-static"]);

/** True when any directory segment of a workspace-relative path is vendor/build/VCS output. */
export function isIgnoredWatchPath(rel: string): boolean {
  const parts = rel.split(/[\\/]/);
  for (let i = 0; i < parts.length - 1; i++) if (IGNORE.has(parts[i]) || EXTRA_IGNORED.has(parts[i])) return true;
  // The leaf itself being one of these directories (renamed/created/removed as a whole).
  const leaf = parts[parts.length - 1];
  return IGNORE.has(leaf) || EXTRA_IGNORED.has(leaf);
}

export interface WatchSink {
  created(rel: string): void;
  changed(rel: string): void;
  deleted(rel: string): void;
}

export interface WatchCoalescer {
  push(event: string, filename: string | Buffer | null): void;
  dispose(): void;
}

const MAX_KNOWN = 50_000;

export function createWatchCoalescer(
  sink: WatchSink,
  exists: (rel: string) => Promise<boolean>,
  windowMs = 75,
): WatchCoalescer {
  const pending = new Map<string, "change" | "rename">();
  const known = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const flush = async (): Promise<void> => {
    timer = undefined;
    const batch = [...pending];
    pending.clear();
    await Promise.all(batch.map(async ([rel, kind]) => {
      if (disposed) return;
      if (kind === "change") {
        known.add(rel);
        sink.changed(rel);
        return;
      }
      if (await exists(rel)) {
        if (disposed) return;
        if (known.has(rel)) { sink.changed(rel); return; }
        if (known.size >= MAX_KNOWN) known.clear();
        known.add(rel);
        sink.created(rel);
      } else {
        known.delete(rel);
        if (!disposed) sink.deleted(rel);
      }
    }));
  };

  return {
    push(event, filename) {
      if (disposed || !filename) return;
      const rel = String(filename);
      if (isIgnoredWatchPath(rel)) return;
      // A rename dominates a change: the file set moved.
      if (event === "rename" || pending.get(rel) === undefined) pending.set(rel, event === "rename" ? "rename" : "change");
      timer ??= setTimeout(() => { void flush(); }, windowMs);
    },
    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      pending.clear();
      known.clear();
    },
  };
}
