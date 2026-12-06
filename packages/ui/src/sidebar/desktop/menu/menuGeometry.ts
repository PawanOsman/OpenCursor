/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure geometry for flyouts: placement with edge flipping and the "safe triangle" that keeps a flyout open
// while the pointer moves diagonally towards it. No DOM access, so it is unit-testable.
import type { Box, Point } from "./menuTypes";

export interface FlyoutPlacement { left: number; top: number; side: "right" | "left"; maxHeight?: number }

/**
 * Where a flyout of `size` goes next to its parent row. Prefers the right of the parent menu (`parent`), flips to
 * the left when it does not fit, then clamps into the viewport; taller than the viewport means scrolling (`maxHeight`).
 * `row` is the opening row: the flyout's first item lines up with it (`inset` = the menu's vertical padding).
 */
export function placeFlyout(row: Box, parent: Box, size: { width: number; height: number }, viewport: { width: number; height: number }, margin = 8, overlap = 4, inset = 4): FlyoutPlacement {
  const fitsRight = parent.right - overlap + size.width <= viewport.width - margin;
  const fitsLeft = parent.left + overlap - size.width >= margin;
  const side: "right" | "left" = fitsRight || !fitsLeft ? "right" : "left";
  let left = side === "right" ? parent.right - overlap : parent.left + overlap - size.width;
  left = Math.max(margin, Math.min(left, viewport.width - size.width - margin));
  const room = viewport.height - margin * 2;
  let top = row.top - inset;
  let maxHeight: number | undefined;
  if (size.height > room) { maxHeight = room; top = margin; } else top = Math.max(margin, Math.min(top, viewport.height - size.height - margin));
  return { left, top, side, maxHeight };
}

const cross = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

/** True when `p` lies in triangle `a`,`b`,`c` (either winding, edges included). */
export function insideTriangle(p: Point, a: Point, b: Point, c: Point): boolean {
  const d1 = cross(a, b, p), d2 = cross(b, c, p), d3 = cross(c, a, p);
  const negative = d1 < 0 || d2 < 0 || d3 < 0, positive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(negative && positive);
}

/**
 * Safe triangle: apex = where the pointer was when it last moved over the opening row, base = the flyout's edge
 * facing the parent. While the pointer stays inside it the flyout must not close or switch to a sibling row.
 */
export function inSafeTriangle(pointer: Point, apex: Point, flyout: Box, side: "right" | "left"): boolean {
  const x = side === "right" ? flyout.left : flyout.right;
  return insideTriangle(pointer, apex, { x, y: flyout.top }, { x, y: flyout.bottom });
}
