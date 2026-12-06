/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { checkPoint, parsePoint, parseRegion, toImage, toPhysical, viewScale } from "./coords";
import { ComputerError, type ComputerView } from "./types";

// A display the model sees downscaled: physical = round(dip * scaleFactor), image = physical * min(1, maxEdge / longest).
function viewFor(dipW: number, dipH: number, scaleFactor: number, maxEdge: number, origin = { x: 0, y: 0 }): ComputerView {
  const physical = { width: Math.round(dipW * scaleFactor), height: Math.round(dipH * scaleFactor) };
  const scale = Math.min(1, maxEdge / Math.max(physical.width, physical.height));
  return { viewId: "v", displayId: "1", origin, physical, image: { width: Math.max(1, Math.round(physical.width * scale)), height: Math.max(1, Math.round(physical.height * scale)) }, epoch: 1 };
}

describe("coordinate mapping", () => {
  it.each([[1, 1280], [1.25, 1280], [1.5, 1280], [2, 1280], [1, 2560], [1.5, 512]])("round trips within one pixel at %sx scale, max edge %s", (scaleFactor, maxEdge) => {
    const view = viewFor(1920, 1080, scaleFactor, maxEdge);
    for (let x = 0; x < view.image.width; x += 37) {
      for (let y = 0; y < view.image.height; y += 41) {
        const phys = toPhysical(view, { x, y });
        const back = toImage(view, phys);
        expect(Math.abs(back.x - x)).toBeLessThanOrEqual(1);
        expect(Math.abs(back.y - y)).toBeLessThanOrEqual(1);
        expect(phys.x).toBeGreaterThanOrEqual(0);
        expect(phys.x).toBeLessThan(view.physical.width);
      }
    }
  });
  it("maps 125% and 150% displays onto physical pixels", () => {
    const v150 = viewFor(1280, 720, 1.5, 1280);
    expect(v150.physical).toEqual({ width: 1920, height: 1080 });
    expect(v150.image).toEqual({ width: 1280, height: 720 });
    expect(viewScale(v150)).toBe(1.5);
    expect(toPhysical(v150, { x: 412, y: 300 })).toEqual({ x: 618, y: 450 });
    const v125 = viewFor(1536, 864, 1.25, 1280);
    expect(v125.physical).toEqual({ width: 1920, height: 1080 });
    expect(toPhysical(v125, { x: 640, y: 360 })).toEqual({ x: 960, y: 540 });
  });
  it("never upscales a small display", () => {
    const view = viewFor(800, 600, 1, 1280);
    expect(view.image).toEqual({ width: 800, height: 600 });
    expect(toPhysical(view, { x: 123, y: 456 })).toEqual({ x: 123, y: 456 });
  });
  it("adds the origin of a mixed-DPI secondary display with negative coordinates", () => {
    const view = viewFor(1280, 1024, 1, 1280, { x: -1280, y: -200 });
    expect(toPhysical(view, { x: 0, y: 0 })).toEqual({ x: -1280, y: -200 });
    expect(toPhysical(view, { x: 1279, y: 1023 })).toEqual({ x: -1, y: 823 });
  });
  it("maps region views with the region origin included", () => {
    // 2x zoom into a region: the model sees 640x360 for a 320x180 physical rectangle at (400, 200).
    const view: ComputerView = { viewId: "r", displayId: "1", origin: { x: 400, y: 200 }, physical: { width: 320, height: 180 }, image: { width: 640, height: 360 }, epoch: 1 };
    expect(toPhysical(view, { x: 0, y: 0 })).toEqual({ x: 400, y: 200 });
    expect(toPhysical(view, { x: 320, y: 180 })).toEqual({ x: 560, y: 290 });
    expect(toImage(view, { x: 560, y: 290 })).toEqual({ x: 320, y: 180 });
  });
  it("clamps rounding at the last pixel", () => {
    const view = viewFor(1920, 1080, 1, 1280);
    expect(toPhysical(view, { x: view.image.width - 1, y: view.image.height - 1 })).toEqual({ x: 1919, y: 1079 });
    expect(toPhysical(view, { x: 99999, y: 99999 })).toEqual({ x: 1919, y: 1079 });
  });
  it("handles odd sizes", () => {
    const view = viewFor(1367, 769, 1, 1280);
    expect(view.image).toEqual({ width: 1280, height: 720 });
    const phys = toPhysical(view, { x: 1279, y: 719 });
    expect(phys.x).toBeLessThan(1367);
    expect(phys.y).toBeLessThan(769);
  });
});

describe("validation", () => {
  const view = viewFor(1920, 1080, 1, 1280);
  it("parses integer points only", () => {
    expect(parsePoint([3, 4], "coordinate")).toEqual({ x: 3, y: 4 });
    for (const bad of [undefined, [1], [1, 2, 3], ["1", 2], [1.5, 2], [NaN, 1], "1,2", null]) {
      expect(() => parsePoint(bad, "coordinate")).toThrow(ComputerError);
    }
    expect(() => parsePoint([1.5, 2], "start_coordinate")).toThrow(/start_coordinate/);
  });
  it("rejects points outside the screenshot instead of clamping", () => {
    expect(checkPoint(view, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    expect(checkPoint(view, { x: 1279, y: 719 })).toEqual({ x: 1279, y: 719 });
    for (const p of [{ x: -1, y: 0 }, { x: 0, y: -1 }, { x: 1280, y: 0 }, { x: 0, y: 720 }]) {
      expect(() => checkPoint(view, p)).toThrow(/outside the screenshot \(1280x720\)/);
    }
  });
  it("validates regions", () => {
    expect(parseRegion([0, 0, 1280, 720], view)).toEqual([0, 0, 1280, 720]);
    expect(parseRegion([10, 20, 110, 220], view)).toEqual([10, 20, 110, 220]);
    for (const bad of [[0, 0, 1281, 720], [-1, 0, 100, 100], [50, 50, 50, 100], [60, 0, 50, 100], [0, 0, 4, 100], [0, 0, 100], ["a", 0, 1, 1], [0.5, 0, 100, 100], undefined]) {
      expect(() => parseRegion(bad, view)).toThrow(ComputerError);
    }
  });
});
