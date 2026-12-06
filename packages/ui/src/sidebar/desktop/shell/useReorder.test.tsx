/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { computeShifts, type ReorderLayout } from "./useReorder";

const layout = (heights: number[], ids: string[]): ReorderLayout => {
  const tops = new Map<string, number>(), strides = new Map<string, number>();
  let at = 100;
  ids.forEach((id, index) => { tops.set(id, at); strides.set(id, heights[index]); at += heights[index]; });
  return { tops, strides };
};
const IDS = ["a", "b", "c", "d"];

describe("computeShifts", () => {
  it("slides neighbours up and the dragged row down when moving later", () => {
    const shifts = computeShifts(IDS, "a", "c", "after", layout([30, 30, 30, 30], IDS));
    expect(Object.fromEntries(shifts)).toEqual({ a: 60, b: -30, c: -30 });
  });
  it("slides neighbours down and the dragged row up when moving earlier", () => {
    const shifts = computeShifts(IDS, "d", "b", "before", layout([30, 30, 30, 30], IDS));
    expect(Object.fromEntries(shifts)).toEqual({ d: -60, b: 30, c: 30 });
  });
  it("accounts for rows of different heights", () => {
    const shifts = computeShifts(IDS, "a", "b", "after", layout([50, 20, 30, 30], IDS));
    expect(Object.fromEntries(shifts)).toEqual({ a: 20, b: -50 });
  });
  it("moves nothing when the drop would leave the row in place", () => {
    expect(computeShifts(IDS, "b", "a", "after", layout([30, 30, 30, 30], IDS)).size).toBe(0);
    expect(computeShifts(IDS, "b", "b", "before", layout([30, 30, 30, 30], IDS)).size).toBe(0);
  });
  it("ignores unknown ids and missing layout", () => {
    expect(computeShifts(IDS, "x", "a", "before", layout([30, 30, 30, 30], IDS)).size).toBe(0);
    expect(computeShifts(IDS, "a", "x", "before", layout([30, 30, 30, 30], IDS)).size).toBe(0);
    expect(computeShifts(IDS, "a", "c", "after", { tops: new Map(), strides: new Map() }).size).toBe(0);
  });
});

describe("sidebar drag styling", () => {
  const css = readFileSync(resolve(__dirname, "../sidebar-order.css"), "utf8");
  it("never uses a grab cursor", () => { expect(css).not.toMatch(/cursor:\s*grab/); });
  it("slides rows and turns animation off for reduced motion", () => {
    expect(css).toMatch(/translate: 0 var\(--dk-shift/);
    expect(css).toMatch(/prefers-reduced-motion: reduce[\s\S]*transition: none/);
  });
});
