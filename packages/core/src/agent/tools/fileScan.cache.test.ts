/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { invalidateScanCache, scanFilesCached } from "./fileScan";

const roots: string[] = [];
beforeEach(() => invalidateScanCache());
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function bigTree(dirs = 20, perDir = 150): string {
  const root = mkdtempSync(join(tmpdir(), "oc-scan-cache-")); roots.push(root);
  for (let d = 0; d < dirs; d++) {
    const dir = join(root, `pkg${d}`);
    mkdirSync(dir, { recursive: true });
    for (let f = 0; f < perDir; f++) writeFileSync(join(dir, `f${f}.ts`), "x");
  }
  return root;
}

describe("scanFilesCached", () => {
  it("serves a workspace above the cap from cache (truncated results are cached too)", async () => {
    const root = bigTree(); // 3000 files, cap 1000
    const first = await scanFilesCached(root, { maxFiles: 1000 });
    expect(first.truncated).toBe(true);
    expect(first.files).toHaveLength(1000);
    const second = await scanFilesCached(root, { maxFiles: 1000 });
    expect(second).toBe(first); // same object: no second walk
  });

  it("shares one walk between concurrent callers", async () => {
    const root = bigTree();
    const results = await Promise.all(Array.from({ length: 6 }, () => scanFilesCached(root)));
    for (const r of results) expect(r).toBe(results[0]);
    expect(results[0].files).toHaveLength(3000);
  });

  it("an aborted caller returns at once and does not poison the shared walk", async () => {
    const root = bigTree();
    const ac = new AbortController();
    const aborted = scanFilesCached(root, { signal: ac.signal });
    const kept = scanFilesCached(root);
    ac.abort();
    expect((await aborted).truncated).toBe(true);
    const done = await kept;
    expect(done.truncated).toBe(false);
    expect(done.files).toHaveLength(3000);
  });

  it("aborting the only caller cancels the walk and caches nothing", async () => {
    const root = bigTree();
    const ac = new AbortController();
    const p = scanFilesCached(root, { signal: ac.signal });
    ac.abort();
    await p;
    await new Promise((r) => setTimeout(r, 50));
    const fresh = await scanFilesCached(root);
    expect(fresh.truncated).toBe(false);
    expect(fresh.files).toHaveLength(3000);
  });

  it("invalidation discards cached and in-flight results", async () => {
    const root = bigTree(2, 10);
    const a = await scanFilesCached(root);
    writeFileSync(join(root, "pkg0", "new.ts"), "x");
    invalidateScanCache();
    const b = await scanFilesCached(root);
    expect(b.files.length).toBe(a.files.length + 1);
  });

  it("withStats:false skips the per-file stat and is satisfied by a stat'd listing", async () => {
    const root = bigTree(2, 10);
    const lean = await scanFilesCached(root, { withStats: false });
    expect(lean.files.every((f) => f.size === 0 && f.mtimeMs === 0)).toBe(true);
    invalidateScanCache();
    const full = await scanFilesCached(root);
    expect(full.files.every((f) => f.size === 1 && f.mtimeMs > 0)).toBe(true);
    expect(await scanFilesCached(root, { withStats: false })).toBe(full);
  });
});
