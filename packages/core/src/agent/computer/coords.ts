/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Coordinate checks of the Computer tool. The model works in the pixels of its latest screenshot (a
// downscaled copy of the real screen); the host maps them to physical pixels (apps/desktop/src/computer/coords.ts).
// The core validates against the view first so a wrong coordinate is reported to the model instead of being clamped.
import { ComputerError, type ComputerPoint, type ComputerView } from "./types";

const isInt = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n);

export function parsePoint(value: unknown, name: string): ComputerPoint {
  if (!Array.isArray(value) || value.length !== 2 || !isInt(value[0]) || !isInt(value[1])) {
    throw new ComputerError("BAD_ARGUMENT", `error: ${name} must be [x, y] integers in screenshot pixels`);
  }
  return { x: value[0], y: value[1] };
}

/** Rejects (never clamps) a point outside the screenshot. */
export function checkPoint(view: ComputerView, point: ComputerPoint, name = "coordinate"): ComputerPoint {
  if (point.x < 0 || point.y < 0 || point.x >= view.image.width || point.y >= view.image.height) {
    throw new ComputerError("BAD_ARGUMENT", `error: ${name} (${point.x}, ${point.y}) is outside the screenshot (${view.image.width}x${view.image.height}); coordinates are pixels of the latest screenshot`);
  }
  return point;
}

export function parseRegion(value: unknown, view: ComputerView): [number, number, number, number] {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(isInt)) {
    throw new ComputerError("BAD_ARGUMENT", "error: region must be [x0, y0, x1, y1] integers in screenshot pixels");
  }
  const [x0, y0, x1, y1] = value as number[];
  if (x1 <= x0 || y1 <= y0) throw new ComputerError("BAD_ARGUMENT", "error: region must have x1 > x0 and y1 > y0");
  if (x0 < 0 || y0 < 0 || x1 > view.image.width || y1 > view.image.height) {
    throw new ComputerError("BAD_ARGUMENT", `error: region [${x0}, ${y0}, ${x1}, ${y1}] is outside the screenshot (${view.image.width}x${view.image.height})`);
  }
  if (x1 - x0 < 8 || y1 - y0 < 8) throw new ComputerError("BAD_ARGUMENT", "error: region is too small (minimum 8x8 pixels)");
  return [x0, y0, x1, y1];
}

/** Mirror of the host mapping: phys = origin + round(p * physical / image), clamped to the view. */
export function toPhysical(view: ComputerView, p: ComputerPoint): ComputerPoint {
  const clamp = (v: number, max: number) => Math.min(max - 1, Math.max(0, v));
  return {
    x: view.origin.x + clamp(Math.round(p.x * view.physical.width / view.image.width), view.physical.width),
    y: view.origin.y + clamp(Math.round(p.y * view.physical.height / view.image.height), view.physical.height),
  };
}

export function toImage(view: ComputerView, phys: ComputerPoint): ComputerPoint {
  return {
    x: Math.round((phys.x - view.origin.x) * view.image.width / view.physical.width),
    y: Math.round((phys.y - view.origin.y) * view.image.height / view.physical.height),
  };
}

/** Physical pixels per screenshot pixel, e.g. 1.5 when a 1920x1080 screen is shown as 1280x720. */
export function viewScale(view: ComputerView): number {
  return view.physical.width / view.image.width;
}
