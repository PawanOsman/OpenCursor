/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { buildView, imageSizeFor, intersectRects, physicalInView, regionToPhysical, toImage, toPhysical } from "./coords";

const view = (physW: number, physH: number, maxEdge = 1280, origin = { x: 0, y: 0 }) =>
  buildView({ viewId: "v1", displayId: "1", origin, physical: { width: physW, height: physH }, maxEdge, epoch: 1 });

describe("imageSizeFor", () => {
  it("never upscales and keeps the aspect ratio", () => {
    expect(imageSizeFor({ width: 1920, height: 1080 }, 1280)).toEqual({ width: 1280, height: 720 });
    expect(imageSizeFor({ width: 800, height: 600 }, 1280)).toEqual({ width: 800, height: 600 });
    expect(imageSizeFor({ width: 1000, height: 3000 }, 1000)).toEqual({ width: 333, height: 1000 });
  });
  it("never returns an empty image", () => {
    expect(imageSizeFor({ width: 1, height: 1 }, 512)).toEqual({ width: 1, height: 1 });
    expect(imageSizeFor({ width: 4000, height: 1 }, 512).height).toBe(1);
  });
});

describe("coordinate mapping at common display scales", () => {
  // Windows physical pixels for a 1920x1080 panel at 100/125/150/200% are all the same panel; the logical (DIP) sizes differ.
  const cases: [string, number, number][] = [
    ["100%", 1920, 1080], ["125% (physical of a 2400x1350 panel)", 2400, 1350], ["150% (3840x2160 panel)", 3840, 2160], ["200% (3840x2160 panel at 1920 DIP)", 3840, 2160],
  ];
  for (const [name, w, h] of cases) {
    it(`round trip stays within one image pixel at ${name}`, () => {
      const v = view(w, h);
      const ratio = w / v.image.width;
      for (const p of [{ x: 0, y: 0 }, { x: 10, y: 20 }, { x: v.image.width - 1, y: v.image.height - 1 }, { x: 411, y: 299 }, { x: Math.floor(v.image.width / 2), y: Math.floor(v.image.height / 2) }]) {
        const phys = toPhysical(v, p);
        const back = toImage(v, phys);
        expect(Math.abs(back.x - p.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(back.y - p.y)).toBeLessThanOrEqual(1);
        expect(phys.x).toBeGreaterThanOrEqual(0);
        expect(phys.x).toBeLessThan(w);
        expect(Math.abs(phys.x - p.x * ratio)).toBeLessThanOrEqual(1);
      }
    });
  }
  it("maps the documented 1920x1080 -> 1280x720 example exactly", () => {
    const v = view(1920, 1080);
    expect(v.image).toEqual({ width: 1280, height: 720 });
    expect(toPhysical(v, { x: 412, y: 300 })).toEqual({ x: 618, y: 450 });
  });
  it("is the identity when nothing is downscaled", () => {
    const v = view(1024, 768);
    expect(toPhysical(v, { x: 17, y: 99 })).toEqual({ x: 17, y: 99 });
  });
  it("supports a mixed-DPI layout with a negative origin (secondary monitor left of the primary)", () => {
    const left = view(2560, 1440, 1280, { x: -2560, y: -200 });
    expect(left.image).toEqual({ width: 1280, height: 720 });
    expect(toPhysical(left, { x: 0, y: 0 })).toEqual({ x: -2560, y: -200 });
    expect(toPhysical(left, { x: 640, y: 360 })).toEqual({ x: -1280, y: 520 });
    expect(toImage(left, { x: -1280, y: 520 })).toEqual({ x: 640, y: 360 });
    expect(physicalInView(left, { x: -1, y: 0 })).toBe(true);
    expect(physicalInView(left, { x: 0, y: 0 })).toBe(false);
  });
  it("handles odd sizes without leaving the display", () => {
    const v = view(1366, 768, 1000);
    const corner = toPhysical(v, { x: v.image.width - 1, y: v.image.height - 1 });
    expect(corner.x).toBeLessThanOrEqual(1365);
    expect(corner.y).toBeLessThanOrEqual(767);
  });
  it("clamps only the rounding at the last pixel", () => {
    const v = view(1001, 1001, 500);
    expect(toPhysical(v, { x: v.image.width - 1, y: v.image.height - 1 }).x).toBeLessThanOrEqual(1000);
  });
});

describe("validation", () => {
  const v = view(1920, 1080);
  it("rejects points outside the screenshot instead of clamping", () => {
    for (const p of [{ x: -1, y: 0 }, { x: 0, y: -1 }, { x: 1280, y: 0 }, { x: 0, y: 720 }, { x: 5000, y: 5000 }]) {
      expect(() => toPhysical(v, p)).toThrowError(/outside the screenshot/);
    }
  });
  it("rejects non-finite coordinates", () => {
    expect(() => toPhysical(v, { x: Number.NaN, y: 1 })).toThrowError(/finite/);
    expect(() => toPhysical(v, { x: 1, y: Number.POSITIVE_INFINITY })).toThrowError(/finite/);
  });
});

describe("regions", () => {
  const v = view(1920, 1080, 1280, { x: 100, y: 50 });
  it("maps a region to a physical rectangle including the view origin", () => {
    expect(regionToPhysical(v, [0, 0, 640, 360])).toEqual({ x: 100, y: 50, width: 960, height: 540 });
    expect(regionToPhysical(v, [640, 360, 1280, 720])).toEqual({ x: 1060, y: 590, width: 960, height: 540 });
  });
  it("accepts a region ending exactly on the image edge and keeps at least one pixel", () => {
    const r = regionToPhysical(v, [1279, 719, 1280, 720]);
    expect(r.width).toBeGreaterThanOrEqual(1);
    expect(r.height).toBeGreaterThanOrEqual(1);
    expect(r.x + r.width).toBeLessThanOrEqual(100 + 1920);
  });
  it("rejects inverted, empty and out-of-range regions", () => {
    for (const region of [[10, 10, 10, 20], [20, 20, 10, 30], [-1, 0, 10, 10], [0, 0, 1281, 10], [0, 0, 10, 721]]) {
      expect(() => regionToPhysical(v, region)).toThrowError(/region/);
    }
    expect(() => regionToPhysical(v, [1, 2, 3] as unknown as number[])).toThrowError(/region/);
  });
});

describe("intersectRects", () => {
  it("intersects and reports empty overlaps", () => {
    expect(intersectRects({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 })).toEqual({ x: 5, y: 5, width: 5, height: 5 });
    expect(intersectRects({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 5, height: 5 })).toBeUndefined();
  });
});
