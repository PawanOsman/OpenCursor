/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Reuse of the last full-resolution grab of a display for zoom / region captures: several zooms in a row look at the same pixels, so only
// the first one pays for a screen grab. A cached frame is valid for a short time, only while no input was sent and the display layout is unchanged.
import type { Frame } from "./env";

export const FRAME_CACHE_TTL_MS = 1500;

interface Entry { frame: Frame; at: number; inputSeq: number; epoch: number }

export class FrameCache {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now, private readonly ttlMs = FRAME_CACHE_TTL_MS) {}

  get(displayId: string, inputSeq: number, epoch: number): Frame | undefined {
    const entry = this.entries.get(displayId);
    if (!entry) return undefined;
    if (entry.inputSeq !== inputSeq || entry.epoch !== epoch || this.now() - entry.at >= this.ttlMs) { this.entries.delete(displayId); return undefined; }
    return entry.frame;
  }

  set(displayId: string, frame: Frame, inputSeq: number, epoch: number): void {
    this.entries.set(displayId, { frame, at: this.now(), inputSeq, epoch });
    while (this.entries.size > 8) this.entries.delete(this.entries.keys().next().value as string);
  }

  clear(): void { this.entries.clear(); }
}
