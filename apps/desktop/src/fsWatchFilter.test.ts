/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWatchCoalescer, isIgnoredWatchPath } from "./fsWatchFilter";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function harness(existing: Set<string>) {
  const log: string[] = [];
  const exists = vi.fn(async (rel: string) => existing.has(rel));
  const c = createWatchCoalescer({ created: r => log.push(`create ${r}`), changed: r => log.push(`change ${r}`), deleted: r => log.push(`delete ${r}`) }, exists, 75);
  return { c, log, exists };
}

describe("isIgnoredWatchPath", () => {
  it("rejects dependency, VCS and build output at any depth", () => {
    for (const p of ["node_modules/a/b.js", "pkg/node_modules/x.js", ".git/index.lock", "dist/a.js", "a/out/b", "target/debug/x", ".venv/lib/x.py", "x/__pycache__/m.pyc", "build", ".next/cache/x"]) expect(isIgnoredWatchPath(p), p).toBe(true);
    for (const p of ["src/a.ts", "README.md", "src/build.ts", "docs/outline/x.md"]) expect(isIgnoredWatchPath(p), p).toBe(false);
  });
});

describe("watch coalescer", () => {
  it("never stats ignored paths", async () => {
    const { c, log, exists } = harness(new Set());
    for (let i = 0; i < 500; i++) c.push("rename", `node_modules/pkg${i}/index.js`);
    c.push("rename", ".git/HEAD.lock");
    await vi.advanceTimersByTimeAsync(200);
    expect(exists).not.toHaveBeenCalled();
    expect(log).toEqual([]);
  });

  it("collapses a burst of events for one path into one stat and one notification", async () => {
    const { c, log, exists } = harness(new Set(["src/a.ts"]));
    for (let i = 0; i < 6; i++) { c.push("rename", "src/a.ts"); c.push("change", "src/a.ts"); }
    await vi.advanceTimersByTimeAsync(100);
    expect(exists).toHaveBeenCalledTimes(1);
    expect(log).toEqual(["create src/a.ts"]);
  });

  it("reports a rename of a known existing file as a change so saves do not look like creates", async () => {
    const { c, log } = harness(new Set(["src/a.ts"]));
    c.push("rename", "src/a.ts");
    await vi.advanceTimersByTimeAsync(100);
    c.push("rename", "src/a.ts"); // atomic save: temp file renamed over it
    await vi.advanceTimersByTimeAsync(100);
    c.push("rename", "src/a.ts");
    await vi.advanceTimersByTimeAsync(100);
    expect(log).toEqual(["create src/a.ts", "change src/a.ts", "change src/a.ts"]);
  });

  it("reports delete when the file is gone and create again after that", async () => {
    const existing = new Set(["a.txt"]);
    const { c, log } = harness(existing);
    c.push("rename", "a.txt"); await vi.advanceTimersByTimeAsync(100);
    existing.delete("a.txt");
    c.push("rename", "a.txt"); await vi.advanceTimersByTimeAsync(100);
    existing.add("a.txt");
    c.push("rename", "a.txt"); await vi.advanceTimersByTimeAsync(100);
    expect(log).toEqual(["create a.txt", "delete a.txt", "create a.txt"]);
  });

  it("emits nothing after dispose", async () => {
    const { c, log } = harness(new Set(["a"]));
    c.push("change", "a");
    c.dispose();
    await vi.advanceTimersByTimeAsync(200);
    expect(log).toEqual([]);
  });
});
