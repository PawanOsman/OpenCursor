/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// "Come look" signals for a window the user is not looking at: the taskbar button flashes and gets a small dot, until the window is
// focused again. No notification window or toast is created (the desktop app opens no windows beyond the allowed ones).

export type AttentionReason = "finished" | "approval" | "question" | "info";

export interface AttentionWindow {
  isDestroyed(): boolean;
  isFocused(): boolean;
  isMinimized?(): boolean;
  flashFrame(flag: boolean): void;
  setOverlayIcon?(image: unknown, description: string): void;
  on(event: "focus", listener: () => void): unknown;
}

const LABELS: Record<AttentionReason, string> = {
  finished: "OpenCursor finished",
  approval: "OpenCursor needs your approval",
  question: "OpenCursor has a question",
  info: "OpenCursor has news",
};

/** BGRA pixels of a filled circle (what nativeImage.createFromBitmap expects on Windows). */
export function dotBitmap(size: number, color: { r: number; g: number; b: number }): Buffer {
  const buffer = Buffer.alloc(size * size * 4);
  const c = (size - 1) / 2, radius = size / 2 - 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const distance = Math.hypot(x - c, y - c);
      const alpha = distance <= radius - 0.5 ? 255 : distance <= radius + 0.5 ? Math.round(255 * (radius + 0.5 - distance)) : 0;
      const at = (y * size + x) * 4;
      buffer[at] = Math.round(color.b * alpha / 255); buffer[at + 1] = Math.round(color.g * alpha / 255); buffer[at + 2] = Math.round(color.r * alpha / 255); buffer[at + 3] = alpha;
    }
  }
  return buffer;
}

export class Attention {
  private pending = 0;
  constructor(
    private readonly win: () => AttentionWindow | undefined,
    private readonly options: { overlay?(): unknown; badge?(count: number): void } = {},
  ) {}

  /** Starts listening for the window being focused; call once the window exists. */
  attach(): void {
    const win = this.win();
    win?.on("focus", () => this.clear());
  }

  /** Flashes the taskbar button and shows the dot, unless the user is already looking at the window. Returns whether it did. */
  signal(reason: AttentionReason = "info"): boolean {
    const win = this.win();
    if (!win || win.isDestroyed() || (win.isFocused() && !(win.isMinimized?.() ?? false))) return false;
    this.pending++;
    try {
      win.flashFrame(true);
      const overlay = this.options.overlay?.();
      if (overlay) win.setOverlayIcon?.(overlay, LABELS[reason]);
      this.options.badge?.(this.pending);
    } catch { /* the window went away while signalling */ }
    return true;
  }

  /** The user came back: stop flashing and remove the dot. */
  clear(): void {
    if (!this.pending) return;
    this.pending = 0;
    const win = this.win();
    try {
      if (win && !win.isDestroyed()) { win.flashFrame(false); win.setOverlayIcon?.(null, ""); }
      this.options.badge?.(0);
    } catch { /* closing */ }
  }

  get count(): number { return this.pending; }
}
