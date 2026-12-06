/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { insideTriangle, inSafeTriangle, placeFlyout } from "./menuGeometry";

const viewport = { width: 1000, height: 700 };
const parent = { left: 100, top: 50, right: 300, bottom: 400 };
const row = { left: 100, top: 100, right: 300, bottom: 124 };

describe("placeFlyout", () => {
  it("opens to the right, overlapping the parent by 4px and lining up with the row", () => {
    expect(placeFlyout(row, parent, { width: 200, height: 150 }, viewport)).toEqual({ left: 296, top: 96, side: "right", maxHeight: undefined });
  });

  it("flips left when it does not fit right but fits left", () => {
    const p = placeFlyout(row, { left: 700, top: 50, right: 900, bottom: 400 }, { width: 220, height: 100 }, viewport);
    expect(p.side).toBe("left");
    expect(p.left).toBe(700 + 4 - 220);
  });

  it("stays right and clamps when neither side fits", () => {
    const p = placeFlyout(row, { left: 20, top: 50, right: 300, bottom: 400 }, { width: 800, height: 100 }, { width: 500, height: 700 });
    expect(p.side).toBe("right");
    expect(p.left).toBe(8);
  });

  it("clamps vertically at the bottom edge", () => {
    const p = placeFlyout({ ...row, top: 650, bottom: 674 }, parent, { width: 200, height: 200 }, viewport);
    expect(p.top).toBe(700 - 200 - 8);
  });

  it("scrolls (maxHeight) when taller than the viewport", () => {
    const p = placeFlyout(row, parent, { width: 200, height: 900 }, viewport);
    expect(p.maxHeight).toBe(684);
    expect(p.top).toBe(8);
  });
});

describe("safe triangle", () => {
  const a = { x: 0, y: 0 }, b = { x: 10, y: 0 }, c = { x: 0, y: 10 };
  it("accepts inside points and rejects outside points for either winding", () => {
    expect(insideTriangle({ x: 2, y: 2 }, a, b, c)).toBe(true);
    expect(insideTriangle({ x: 2, y: 2 }, a, c, b)).toBe(true);
    expect(insideTriangle({ x: 9, y: 9 }, a, b, c)).toBe(false);
  });

  it("spans from the pointer to the facing edge of a right-hand flyout", () => {
    const flyout = { left: 300, top: 50, right: 500, bottom: 250 };
    const apex = { x: 200, y: 100 };
    expect(inSafeTriangle({ x: 250, y: 140 }, apex, flyout, "right")).toBe(true);
    expect(inSafeTriangle({ x: 250, y: 400 }, apex, flyout, "right")).toBe(false);
  });

  it("uses the right edge for a left-hand flyout", () => {
    const flyout = { left: 0, top: 50, right: 100, bottom: 250 };
    expect(inSafeTriangle({ x: 150, y: 120 }, { x: 200, y: 100 }, flyout, "left")).toBe(true);
    expect(inSafeTriangle({ x: 150, y: 500 }, { x: 200, y: 100 }, flyout, "left")).toBe(false);
  });
});
