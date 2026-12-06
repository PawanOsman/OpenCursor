/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Leniency for models that act before they have been shown a screenshot (or ask for a slightly wrong region).
// Instead of failing for "ordering" or range, coordinates are interpreted as well as possible and the result carries a note so the
// model can correct itself. Pure functions; the Computer tool applies them. Once the model has seen a real screenshot, strict
// point checking (coords.ts checkPoint) applies again: clicking at a wrong point silently is worse than an error with a reference.
import { ComputerError, type ComputerPoint, type ComputerView } from "./types";

export type Region = [number, number, number, number];

export const BLIND_REGION_NOTE = "Note: this region was captured without a prior full screenshot, so the coordinates may not be what you intended; take a full screenshot first to get a reliable view of the screen.";
export const blindPointNote = (view: ComputerView): string =>
  `Note: no screenshot had been taken yet, so this action used coordinates in the pixels of the current display (primary by default, ${view.image.width}x${view.image.height}). If it did not hit the right place, take a full screenshot first and use its coordinates.`;

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

const MIN_REGION = 8;

/** Reversed corners are swapped, values rounded and clamped into the view, regions under 8x8 grown around their centre. Throws only for a non-numeric value. */
export function lenientRegion(view: ComputerView, value: unknown, opts: { blind?: boolean } = {}): { region: Region; notes: string[] } {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(finite)) {
    throw new ComputerError("BAD_ARGUMENT", "error: region must be [x0, y0, x1, y1] numbers in screenshot pixels, for example [0, 0, 640, 360]");
  }
  const notes: string[] = [];
  let [x0, y0, x1, y1] = (value as number[]).map(Math.round);
  if (x1 < x0) { [x0, x1] = [x1, x0]; notes.push("the region corners were reversed and have been swapped"); }
  if (y1 < y0) { [y0, y1] = [y1, y0]; if (!notes.length) notes.push("the region corners were reversed and have been swapped"); }
  const W = view.image.width, H = view.image.height;
  let usedPhysical = false;
  // Blind: coordinates beyond the image but inside the physical screen are physical pixels.
  if (opts.blind && (x1 > W || y1 > H) && x1 <= view.physical.width && y1 <= view.physical.height) {
    const sx = W / view.physical.width, sy = H / view.physical.height;
    x0 = Math.round(x0 * sx); x1 = Math.round(x1 * sx); y0 = Math.round(y0 * sy); y1 = Math.round(y1 * sy);
    usedPhysical = true;
    notes.push(`the region was treated as physical screen pixels because it exceeds the screenshot size ${W}x${H}`);
  }
  const requested = [x0, y0, x1, y1];
  x0 = clamp(x0, 0, W - 1); y0 = clamp(y0, 0, H - 1);
  x1 = clamp(x1, 1, W); y1 = clamp(y1, 1, H);
  if (x1 - x0 < MIN_REGION || y1 - y0 < MIN_REGION) {
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const w = Math.min(W, Math.max(MIN_REGION, x1 - x0)), h = Math.min(H, Math.max(MIN_REGION, y1 - y0));
    x0 = clamp(Math.round(cx - w / 2), 0, W - w); y0 = clamp(Math.round(cy - h / 2), 0, H - h);
    x1 = x0 + w; y1 = y0 + h;
    notes.push(`the region was smaller than ${MIN_REGION}x${MIN_REGION} pixels and has been enlarged`);
  }
  if (!usedPhysical && (requested[0] !== x0 || requested[1] !== y0 || requested[2] !== x1 || requested[3] !== y1) && !notes.some(n => n.includes("enlarged"))) {
    notes.push(`the region [${requested.join(", ")}] was clamped to the screenshot (${W}x${H}); used [${x0}, ${y0}, ${x1}, ${y1}]`);
  }
  return { region: [x0, y0, x1, y1], notes };
}

/**
 * Points of ONE action when no screenshot has been seen. Image space first; if any coordinate is outside the image but all fit
 * the physical screen, they are physical pixels (scaled into the image); otherwise they are clamped to the view.
 */
export function resolveBlindPoints(view: ComputerView, points: ComputerPoint[]): { points: ComputerPoint[]; notes: string[]; space: "image" | "physical" | "clamped" } {
  const W = view.image.width, H = view.image.height;
  const inImage = (p: ComputerPoint) => p.x >= 0 && p.y >= 0 && p.x < W && p.y < H;
  if (points.every(inImage)) return { points: points.map(p => ({ ...p })), notes: [], space: "image" };
  const inPhysical = (p: ComputerPoint) => p.x >= 0 && p.y >= 0 && p.x < view.physical.width && p.y < view.physical.height;
  if (points.every(inPhysical)) {
    const sx = W / view.physical.width, sy = H / view.physical.height;
    return {
      points: points.map(p => ({ x: clamp(Math.round(p.x * sx), 0, W - 1), y: clamp(Math.round(p.y * sy), 0, H - 1) })),
      notes: [`(coordinates were treated as physical screen pixels because they exceed the screenshot size ${W}x${H})`],
      space: "physical",
    };
  }
  const clamped = points.map(p => ({ x: clamp(p.x, 0, W - 1), y: clamp(p.y, 0, H - 1) }));
  const notes = points.flatMap((p, i) => p.x !== clamped[i].x || p.y !== clamped[i].y
    ? [`(coordinates were clamped to the screen: requested (${p.x}, ${p.y}), used (${clamped[i].x}, ${clamped[i].y}))`] : []);
  return { points: clamped, notes, space: "clamped" };
}

/** Rounds floats and rejects non-numbers for the lenient (blind) point path. */
export function leniencyPoint(value: unknown, name: string): ComputerPoint {
  if (!Array.isArray(value) || value.length !== 2 || !finite(value[0]) || !finite(value[1])) {
    throw new ComputerError("BAD_ARGUMENT", `error: ${name} must be [x, y] numbers in screenshot pixels`);
  }
  return { x: Math.round(value[0]), y: Math.round(value[1]) };
}
