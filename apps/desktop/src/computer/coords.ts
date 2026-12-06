/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { ComputerError, type ComputerPoint, type ComputerRect, type ComputerSize, type ComputerView } from "@opencursor/core/agent/computer/types";

/** Screenshot size for an area: never upscaled, longest edge <= maxEdge. */
export function imageSizeFor(physical: ComputerSize, maxEdge: number): ComputerSize {
  const longest = Math.max(physical.width, physical.height, 1);
  const scale = Math.min(1, Math.max(1, maxEdge) / longest);
  return { width: Math.max(1, Math.round(physical.width * scale)), height: Math.max(1, Math.round(physical.height * scale)) };
}

export function buildView(args: { viewId: string; displayId: string; origin: ComputerPoint; physical: ComputerSize; maxEdge: number; epoch: number }): ComputerView {
  return { viewId: args.viewId, displayId: args.displayId, origin: { ...args.origin }, physical: { ...args.physical }, image: imageSizeFor(args.physical, args.maxEdge), epoch: args.epoch };
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

function finitePoint(p: ComputerPoint, name: string): void {
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) throw new ComputerError("BAD_ARGUMENT", `${name} must be a finite [x, y] pair.`);
}

/** Screenshot pixel -> physical desktop pixel. Points outside the image are rejected; the clamp only absorbs rounding at the last pixel. */
export function toPhysical(view: ComputerView, p: ComputerPoint): ComputerPoint {
  finitePoint(p, "coordinate");
  if (p.x < 0 || p.y < 0 || p.x >= view.image.width || p.y >= view.image.height) {
    throw new ComputerError("BAD_ARGUMENT", `Coordinate (${p.x}, ${p.y}) is outside the screenshot (${view.image.width}x${view.image.height}). Take a new screenshot and use coordinates inside it.`);
  }
  return {
    x: view.origin.x + clamp(Math.round(p.x * view.physical.width / view.image.width), 0, view.physical.width - 1),
    y: view.origin.y + clamp(Math.round(p.y * view.physical.height / view.image.height), 0, view.physical.height - 1),
  };
}

/** Physical desktop pixel -> screenshot pixel (cursor reporting). May fall outside the image. */
export function toImage(view: ComputerView, phys: ComputerPoint): ComputerPoint {
  return {
    x: Math.round((phys.x - view.origin.x) * view.image.width / view.physical.width),
    y: Math.round((phys.y - view.origin.y) * view.image.height / view.physical.height),
  };
}

export function physicalInView(view: ComputerView, phys: ComputerPoint): boolean {
  return phys.x >= view.origin.x && phys.y >= view.origin.y && phys.x < view.origin.x + view.physical.width && phys.y < view.origin.y + view.physical.height;
}

/** [x0, y0, x1, y1] in screenshot pixels (x1/y1 exclusive, may equal the image size) -> physical rectangle. */
export function regionToPhysical(view: ComputerView, region: readonly number[]): ComputerRect {
  if (!Array.isArray(region) || region.length !== 4 || !region.every(n => Number.isFinite(n))) throw new ComputerError("BAD_ARGUMENT", "region must be [x0, y0, x1, y1].");
  const [x0, y0, x1, y1] = region;
  if (x0 < 0 || y0 < 0 || x1 > view.image.width || y1 > view.image.height || x1 <= x0 || y1 <= y0) {
    throw new ComputerError("BAD_ARGUMENT", `region [${region.join(", ")}] must satisfy 0 <= x0 < x1 <= ${view.image.width} and 0 <= y0 < y1 <= ${view.image.height}.`);
  }
  const px0 = Math.round(x0 * view.physical.width / view.image.width);
  const py0 = Math.round(y0 * view.physical.height / view.image.height);
  const px1 = Math.max(px0 + 1, Math.round(x1 * view.physical.width / view.image.width));
  const py1 = Math.max(py0 + 1, Math.round(y1 * view.physical.height / view.image.height));
  return {
    x: view.origin.x + px0, y: view.origin.y + py0,
    width: Math.min(px1, view.physical.width) - px0, height: Math.min(py1, view.physical.height) - py0,
  };
}

export function intersectRects(a: ComputerRect, b: ComputerRect): ComputerRect | undefined {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}

export function rectContains(rect: ComputerRect, p: ComputerPoint): boolean {
  return p.x >= rect.x && p.y >= rect.y && p.x < rect.x + rect.width && p.y < rect.y + rect.height;
}
