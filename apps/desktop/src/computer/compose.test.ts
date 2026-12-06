/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { blackCanvas, blit, fillBlack, signatureOf, type Bitmap } from "./compose";
import { FrameCache } from "./frameCache";

const solid = (width: number, height: number, bgr: [number, number, number]): Bitmap => {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = bgr[0]; data[i + 1] = bgr[1]; data[i + 2] = bgr[2]; data[i + 3] = 255; }
  return { data, width, height };
};
const px = (b: Bitmap, x: number, y: number) => Array.from(b.data.slice((y * b.width + x) * 4, (y * b.width + x) * 4 + 4));

describe("blackCanvas / blit", () => {
  it("starts opaque black and keeps gaps and unshared areas black", () => {
    const canvas = blackCanvas({ width: 10, height: 6 });
    expect(px(canvas, 3, 3)).toEqual([0, 0, 0, 255]);
    blit(canvas, solid(3, 2, [10, 20, 30]), 1, 1);
    blit(canvas, solid(3, 2, [50, 60, 70]), 7, 4);
    expect(px(canvas, 1, 1)).toEqual([10, 20, 30, 255]);
    expect(px(canvas, 3, 2)).toEqual([10, 20, 30, 255]);
    expect(px(canvas, 4, 1)).toEqual([0, 0, 0, 255]);
    expect(px(canvas, 6, 4)).toEqual([0, 0, 0, 255]);
    expect(px(canvas, 8, 5)).toEqual([50, 60, 70, 255]);
  });
  it("clips parts that stick out of the canvas", () => {
    const canvas = blackCanvas({ width: 4, height: 4 });
    blit(canvas, solid(4, 4, [9, 9, 9]), 2, -2);
    expect(px(canvas, 3, 1)).toEqual([9, 9, 9, 255]);
    expect(px(canvas, 1, 1)).toEqual([0, 0, 0, 255]);
    blit(canvas, solid(2, 2, [1, 1, 1]), 10, 10);
  });
  it("mixed scale: a half-size part keeps its destination rectangle exactly", () => {
    const canvas = blackCanvas({ width: 8, height: 4 });
    blit(canvas, solid(4, 4, [200, 0, 0]), 0, 0);
    blit(canvas, solid(2, 2, [0, 200, 0]), 4, 0);
    expect(px(canvas, 3, 3)).toEqual([200, 0, 0, 255]);
    expect(px(canvas, 5, 1)).toEqual([0, 200, 0, 255]);
    expect(px(canvas, 5, 2)).toEqual([0, 0, 0, 255]);
  });
  it("fillBlack never leaks pixels of an unshared rect", () => {
    const canvas = solid(6, 6, [255, 255, 255]);
    fillBlack(canvas, [{ x: 2, y: 2, width: 2, height: 2 }, { x: -3, y: 4, width: 5, height: 9 }]);
    expect(px(canvas, 2, 2)).toEqual([0, 0, 0, 255]);
    expect(px(canvas, 0, 5)).toEqual([0, 0, 0, 255]);
    expect(px(canvas, 5, 5)).toEqual([255, 255, 255, 255]);
  });
});

describe("signatureOf", () => {
  it("is stable for identical pixels and changes when something visible changes", () => {
    const a = solid(320, 180, [240, 240, 240]);
    const b = solid(320, 180, [240, 240, 240]);
    expect(signatureOf(a)).toBe(signatureOf(b));
    // a dark glyph-sized mark (8x16) changes it
    fillBlack(b, [{ x: 100, y: 60, width: 8, height: 16 }]);
    expect(signatureOf(b)).not.toBe(signatureOf(a));
  });
  it("sees a glyph-sized change in a large frame and a colour-only change", () => {
    const a = solid(1920, 1080, [245, 245, 245]);
    const b = solid(1920, 1080, [245, 245, 245]);
    fillBlack(b, [{ x: 961, y: 541, width: 6, height: 12 }]);
    expect(signatureOf(b)).not.toBe(signatureOf(a));
    const red = solid(320, 180, [200, 60, 60]);
    const blue = solid(320, 180, [60, 60, 200]);
    expect(signatureOf(red)).not.toBe(signatureOf(blue));
  });
  it("ignores sub-level noise", () => {
    const a = solid(320, 180, [100, 100, 100]);
    const b = solid(320, 180, [101, 100, 100]);
    expect(signatureOf(a)).toBe(signatureOf(b));
  });
  it("handles tiny and empty bitmaps", () => {
    expect(signatureOf({ data: Buffer.alloc(0), width: 0, height: 0 })).toBe("empty");
    expect(signatureOf(solid(2, 2, [5, 5, 5]))).toMatch(/^2x2:/);
  });
});

describe("FrameCache", () => {
  const frame = { width: 1, height: 1 } as never;
  it("returns a frame until the TTL, an input, or a layout change invalidates it", () => {
    let now = 1000;
    const cache = new FrameCache(() => now, 1500);
    cache.set("d", frame, 3, 1);
    expect(cache.get("d", 3, 1)).toBe(frame);
    now += 1499;
    expect(cache.get("d", 3, 1)).toBe(frame);
    now += 2;
    expect(cache.get("d", 3, 1)).toBeUndefined();
    cache.set("d", frame, 3, 1);
    expect(cache.get("d", 4, 1)).toBeUndefined();
    cache.set("d", frame, 4, 1);
    expect(cache.get("d", 4, 2)).toBeUndefined();
    cache.set("d", frame, 4, 2);
    cache.clear();
    expect(cache.get("d", 4, 2)).toBeUndefined();
  });
});
