/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("../runtimeDeps", () => ({ importRuntimeDep: vi.fn() }));
import { indexRowsForTest as rows } from "./semanticIndex";

/** Each chunk's vector encodes (file, start) so any misplaced row is detected. */
const vec = (file: number, start: number) => [file, start, file * 1000 + start];

function build(files: number, chunks: number) {
  const idx = rows.empty(3);
  for (let f = 0; f < files; f++) for (let c = 0; c < chunks; c++) rows.push(idx, `f${f}.ts`, c, vec(f, c));
  return idx;
}

function check(idx: unknown, expected: Map<string, number>): void {
  const snap = rows.snapshot(idx);
  const seen = new Map<string, number>();
  for (const row of snap) {
    const f = Number(/^f(\d+)/.exec(row.path)![1]);
    expect(row.vec).toEqual(vec(f, row.start)); // vector still belongs to its meta
    seen.set(row.path, (seen.get(row.path) ?? 0) + 1);
  }
  expect(seen).toEqual(expected);
  for (const [path, n] of expected) {
    const r = rows.rows(idx, path);
    expect(r).toHaveLength(n);
    for (const row of r) expect(snap[row].path).toBe(path);
  }
}

describe("semantic index row bookkeeping", () => {
  it("removes a file's rows by moving tail rows into the holes, keeping vectors and per-file rows consistent", () => {
    const idx = build(6, 4);
    rows.remove(idx, "f2.ts");
    rows.remove(idx, "f5.ts"); // the tail file
    rows.remove(idx, "f0.ts"); // the head file
    rows.remove(idx, "missing.ts");
    check(idx, new Map([["f1.ts", 4], ["f3.ts", 4], ["f4.ts", 4]]));
    expect(rows.snapshot(idx)).toHaveLength(12);
  });

  it("stays correct across many interleaved removals and re-adds", () => {
    const idx = build(40, 5);
    const expected = new Map<string, number>(Array.from({ length: 40 }, (_, f) => [`f${f}.ts`, 5] as [string, number]));
    let seed = 7;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let step = 0; step < 300; step++) {
      const f = Math.floor(rnd() * 40);
      const path = `f${f}.ts`;
      rows.remove(idx, path);
      expected.delete(path);
      if (rnd() < 0.7) {
        const n = 1 + Math.floor(rnd() * 6);
        for (let c = 0; c < n; c++) rows.push(idx, path, c, vec(f, c));
        expected.set(path, n);
      }
    }
    check(idx, expected);
  });

  it("removing from a 50k-row index is proportional to the file, not the index", () => {
    const idx = build(5000, 10); // 50,000 rows
    const t = performance.now();
    for (let f = 0; f < 5000; f += 5) rows.remove(idx, `f${f}.ts`);
    const ms = performance.now() - t;
    expect(rows.snapshot(idx)).toHaveLength(40_000);
    // One full-matrix compaction per removal (the old behaviour) is 1000 x 50k row copies.
    expect(ms).toBeLessThan(500);
  });
});
