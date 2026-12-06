/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import {
  clampDockSize, clampSplit, columnsOf, columnWidths, defaultDockSize, dockGrowth, dockLimits, layoutRects, MIN_PANE, normalizeGrow, resizeColumns, resizeSplit,
} from "./layout";

describe("columnsOf", () => {
  it("fills columns of two in opening order", () => {
    expect(columnsOf([], null)).toEqual([]);
    expect(columnsOf(["files"], null)).toEqual([["files"]]);
    expect(columnsOf(["files", "terminal"], null)).toEqual([["files", "terminal"]]);
    expect(columnsOf(["files", "terminal", "browser"], null)).toEqual([["files", "terminal"], ["browser"]]);
    expect(columnsOf(["tasks", "files", "terminal", "browser", "changes"], null)).toEqual([["tasks", "files"], ["terminal", "browser"], ["changes"]]);
  });
  it("lets an expanded pane fill everything and ignores duplicates", () => {
    expect(columnsOf(["files", "terminal", "browser"], "terminal")).toEqual([["terminal"]]);
    expect(columnsOf(["files", "files", "terminal"], null)).toEqual([["files", "terminal"]]);
    expect(columnsOf(["files"], "browser")).toEqual([["files"]]);
  });
});

describe("column widths", () => {
  it("normalizes invalid grow values to equal shares", () => {
    expect(normalizeGrow(undefined, 2)).toEqual([0.5, 0.5]);
    expect(normalizeGrow([1, -1], 2)).toEqual([0.5, 0.5]);
    expect(normalizeGrow([1, 3], 3)).toEqual([1 / 3, 1 / 3, 1 / 3]);
    expect(normalizeGrow([1, 3], 2)).toEqual([0.25, 0.75]);
  });
  it("keeps every column at its minimum width", () => {
    const widths = columnWidths([0.95, 0.05], 2, 600);
    expect(widths[1]).toBe(MIN_PANE);
    expect(widths[0] + widths[1]).toBeCloseTo(600);
    expect(columnWidths([1, 1, 1], 3, 300).every(w => Math.abs(w - 100) < 1e-9)).toBe(true);
    expect(columnWidths(undefined, 2, 0)).toEqual([0, 0]);
  });
  it("clamps a dragged boundary between both neighbours", () => {
    expect(resizeColumns([300, 300], 0, 100)).toEqual([400, 200]);
    expect(resizeColumns([300, 300], 0, 999)).toEqual([480, 120]);
    expect(resizeColumns([300, 300], 0, -999)).toEqual([120, 480]);
    expect(resizeColumns([100, 100], 0, 10)).toEqual([100, 100]);
    expect(resizeColumns([300, 300], 5, 10)).toEqual([300, 300]);
    expect(resizeColumns([200, 200, 200], 1, 50)).toEqual([200, 250, 150]);
  });
});

describe("row splits", () => {
  it("clamps the share so both panes keep their minimum", () => {
    expect(clampSplit(undefined, 600)).toBe(0.5);
    expect(clampSplit(0.01, 600)).toBeCloseTo(0.2);
    expect(clampSplit(0.99, 600)).toBeCloseTo(0.8);
    expect(clampSplit(0.3, 200)).toBe(0.5);
    expect(clampSplit(Number.NaN, 600)).toBe(0.5);
  });
  it("moves with the pointer", () => {
    expect(resizeSplit(0.5, 600, 60)).toBeCloseTo(0.6);
    expect(resizeSplit(0.5, 600, -1000)).toBeCloseTo(0.2);
    expect(resizeSplit(0.5, 0, 50)).toBe(0.5);
  });
});

describe("layoutRects", () => {
  it("places panes by column and split", () => {
    const rects = layoutRects([["files", "terminal"], ["browser"]], [1, 1], { 0: 0.25 }, null, { w: 1000, h: 800 });
    expect(rects.files).toEqual({ x: 0, y: 0, w: 0.5, h: 0.25 });
    expect(rects.terminal).toEqual({ x: 0, y: 0.25, w: 0.5, h: 0.75 });
    expect(rects.browser).toEqual({ x: 0.5, y: 0, w: 0.5, h: 1 });
  });
  it("gives an expanded pane the whole dock", () => {
    const rects = layoutRects([["files", "terminal"]], undefined, {}, "terminal");
    expect(rects.terminal).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(rects.files?.w).toBe(1);
  });
  it("respects minimum widths when the dock is measured", () => {
    const rects = layoutRects([["files"], ["browser"]], [0.9, 0.1], {}, null, { w: 500, h: 400 });
    expect(rects.browser!.w * 500).toBeCloseTo(MIN_PANE);
  });
});

describe("dock size", () => {
  it("clamps between the minimum and what the chat leaves", () => {
    expect(clampDockSize(100, "right", 1200)).toBe(280);
    expect(clampDockSize(5000, "right", 1200)).toBe(860);
    expect(clampDockSize(5000, "bottom", 800)).toBe(640);
    expect(clampDockSize(50, "top", 800)).toBe(140);
    expect(clampDockSize(500, "left", 500)).toBe(280);
    expect(clampDockSize(500, "right", 0)).toBe(500);
  });
  it("chooses the documented defaults", () => {
    expect(defaultDockSize("right", 1400, 1, false)).toBe(420);
    expect(defaultDockSize("left", 1400, 1, true)).toBe(770);
    expect(defaultDockSize("right", 1400, 2, false)).toBe(640);
    expect(defaultDockSize("bottom", 900, 1, false)).toBe(320);
    // Two columns need 2 x 240 px; the chat gives up room for them (down to 220 px).
    expect(defaultDockSize("right", 800, 2, false)).toBe(480);
  });
  it("lets a multi-column side dock take room from the chat instead of squeezing its panes", () => {
    expect(dockLimits("right", 1400, 1)).toEqual({ min: 280, max: 1060 });
    expect(dockLimits("right", 1400, 3)).toEqual({ min: 720, max: 1060 });
    expect(dockLimits("right", 700, 2)).toEqual({ min: 480, max: 480 });
    // Never below 220 px for the chat, never below the single-column minimum for the dock.
    expect(dockLimits("right", 600, 3)).toEqual({ min: 380, max: 380 });
    expect(clampDockSize(200, "right", 700, 2)).toBe(480);
    expect(dockLimits("bottom", 700, 2)).toEqual({ min: 140, max: 540 });
  });
  it("grows the dock against the side it docks to", () => {
    expect(dockGrowth("right", 30)).toBe(-30);
    expect(dockGrowth("left", 30)).toBe(30);
    expect(dockGrowth("bottom", -20)).toBe(20);
    expect(dockGrowth("top", -20)).toBe(-20);
  });
});
