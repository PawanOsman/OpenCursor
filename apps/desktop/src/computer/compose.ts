/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure pixel helpers for multi-display screenshots and change signatures (no Electron): BGRA bitmap blit into a black canvas
// and the tiny luminance signature used by the "only when the screen changed" mode. Unit-tested with synthetic bitmaps.
import type { ComputerRect, ComputerSize } from "@opencursor/core/agent/computer/types";

export interface Bitmap { data: Uint8Array | Buffer; width: number; height: number }

/** A new opaque black BGRA canvas: whatever is never drawn (gaps, displays that are not shared) stays black. */
export function blackCanvas(size: ComputerSize): Bitmap {
  const data = Buffer.alloc(size.width * size.height * 4);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { data, width: size.width, height: size.height };
}

/** Copies `src` (already scaled to the destination size) into `dst` at (x, y), clipped to the canvas. */
export function blit(dst: Bitmap, src: Bitmap, x: number, y: number): void {
  const x0 = Math.max(0, x), y0 = Math.max(0, y);
  const x1 = Math.min(dst.width, x + src.width), y1 = Math.min(dst.height, y + src.height);
  if (x1 <= x0 || y1 <= y0) return;
  const rowBytes = (x1 - x0) * 4;
  for (let row = y0; row < y1; row++) {
    const from = ((row - y) * src.width + (x0 - x)) * 4;
    const to = (row * dst.width + x0) * 4;
    (dst.data as Buffer).set((src.data as Buffer).subarray(from, from + rowBytes), to);
  }
}

/** Solid black over `rects` (bitmap pixels). */
export function fillBlack(bitmap: Bitmap, rects: readonly ComputerRect[]): void {
  for (const rect of rects) {
    const x0 = Math.max(0, Math.round(rect.x)), y0 = Math.max(0, Math.round(rect.y));
    const x1 = Math.min(bitmap.width, Math.round(rect.x + rect.width)), y1 = Math.min(bitmap.height, Math.round(rect.y + rect.height));
    for (let y = y0; y < y1; y++) {
      for (let i = (y * bitmap.width + x0) * 4, end = (y * bitmap.width + x1) * 4; i < end; i += 4) {
        bitmap.data[i] = 0; bitmap.data[i + 1] = 0; bitmap.data[i + 2] = 0; bitmap.data[i + 3] = 255;
      }
    }
  }
}

/**
 * Change signature: the bitmap averaged into a 96x54 grid of luminance (64 levels) and a coarse red-blue chroma (16 levels), then hashed
 * (FNV-1a). Fine enough that typing a character, a ticked checkbox or a colour-only change shows, coarse enough that sensor-like noise does not.
 * Keep in step with BitmapSignature in windowsHelper.ts.
 */
export function signatureOf(bitmap: Bitmap, gridW = 96, gridH = 54): string {
  const { data, width, height } = bitmap;
  if (width === 0 || height === 0) return "empty";
  const gw = Math.min(gridW, width), gh = Math.min(gridH, height);
  let hash = 0x811c9dc5;
  for (let gy = 0; gy < gh; gy++) {
    const y0 = Math.floor(gy * height / gh), y1 = Math.max(y0 + 1, Math.floor((gy + 1) * height / gh));
    for (let gx = 0; gx < gw; gx++) {
      const x0 = Math.floor(gx * width / gw), x1 = Math.max(x0 + 1, Math.floor((gx + 1) * width / gw));
      // Sample at most 6x6 pixels of the cell: enough to see a changed glyph, cheap for 4K frames.
      const sx = Math.max(1, Math.floor((x1 - x0) / 6)), sy = Math.max(1, Math.floor((y1 - y0) / 6));
      let sum = 0, chroma = 0, count = 0;
      for (let y = y0; y < y1; y += sy) {
        for (let x = x0; x < x1; x += sx) {
          const i = (y * width + x) * 4;
          sum += data[i] * 0.114 + data[i + 1] * 0.587 + data[i + 2] * 0.299;
          chroma += data[i + 2] - data[i];
          count++;
        }
      }
      const level = Math.min(63, Math.floor((sum / Math.max(1, count)) / 4));
      const tint = Math.min(15, Math.max(0, Math.floor((chroma / Math.max(1, count) + 255) / 32)));
      hash = Math.imul(hash ^ (level * 16 + tint), 0x01000193) >>> 0;
    }
  }
  return `${gw}x${gh}:${hash.toString(16)}`;
}
