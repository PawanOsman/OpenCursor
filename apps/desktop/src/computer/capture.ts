/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { desktopCapturer, nativeImage, screen, type Display, type NativeImage } from "electron";
import { ComputerError, type ComputerImage, type ComputerRect, type ComputerSize } from "@opencursor/core/agent/computer/types";
import type { ComposePart, Frame, GrabHint, ScreenDisplay, ScreenEnv } from "./env";
import { blackCanvas, blit, signatureOf } from "./compose";

/** Frame over an Electron NativeImage (BGRA bitmap on little-endian hosts). */
export class NativeFrame implements Frame {
  constructor(readonly image: NativeImage) {}

  /** One image from several frames: each part is cropped, scaled to its destination and copied onto a black canvas. */
  static compose(parts: ComposePart[], size: ComputerSize): NativeFrame {
    const canvas = blackCanvas(size);
    for (const part of parts) {
      if (!(part.frame instanceof NativeFrame)) throw new ComputerError("DRIVER", "Cannot combine these screen captures.");
      const src = part.frame.image.crop({
        x: Math.max(0, Math.round(part.src.x)), y: Math.max(0, Math.round(part.src.y)),
        width: Math.max(1, Math.round(part.src.width)), height: Math.max(1, Math.round(part.src.height)),
      });
      const width = Math.max(1, Math.round(part.dest.width)), height = Math.max(1, Math.round(part.dest.height));
      const scaled = src.getSize().width === width && src.getSize().height === height ? src : src.resize({ width, height, quality: "good" });
      blit(canvas, { data: scaled.toBitmap(), width, height }, Math.round(part.dest.x), Math.round(part.dest.y));
    }
    return new NativeFrame(nativeImage.createFromBitmap(Buffer.from(canvas.data), { width: size.width, height: size.height }));
  }

  signature(): string {
    const { width, height } = this.image.getSize();
    // Look at a small copy: the signature is a coarse luminance grid anyway.
    const small = width > 192 ? this.image.resize({ width: 192, height: Math.max(1, Math.round(height * 192 / width)), quality: "good" }) : this.image;
    const size = small.getSize();
    return signatureOf({ data: small.toBitmap(), width: size.width, height: size.height });
  }

  get width(): number { return this.image.getSize().width; }
  get height(): number { return this.image.getSize().height; }

  crop(rect: ComputerRect): Frame {
    return new NativeFrame(this.image.crop({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) }));
  }

  fill(rects: ComputerRect[]): Frame {
    if (rects.length === 0) return this;
    const { width, height } = this.image.getSize();
    const bitmap = Buffer.from(this.image.toBitmap());
    for (const rect of rects) {
      const x0 = Math.max(0, Math.round(rect.x)), y0 = Math.max(0, Math.round(rect.y));
      const x1 = Math.min(width, Math.round(rect.x + rect.width)), y1 = Math.min(height, Math.round(rect.y + rect.height));
      for (let y = y0; y < y1; y++) {
        const row = (y * width + x0) * 4;
        for (let i = row, end = (y * width + x1) * 4; i < end; i += 4) { bitmap[i] = 0; bitmap[i + 1] = 0; bitmap[i + 2] = 0; bitmap[i + 3] = 255; }
      }
    }
    return new NativeFrame(nativeImage.createFromBitmap(bitmap, { width, height }));
  }

  encode(size: ComputerSize, quality: number, opts: { fast?: boolean } = {}): ComputerImage {
    const { width, height } = this.image.getSize();
    const target = width === size.width && height === size.height ? this.image : this.image.resize({ width: size.width, height: size.height, quality: opts.fast ? "good" : "best" });
    const jpeg = target.toJPEG(Math.max(1, Math.min(100, Math.round(quality))));
    return { mime: "image/jpeg", base64: jpeg.toString("base64"), width: size.width, height: size.height };
  }

  isBlank(): boolean {
    const { width, height } = this.image.getSize();
    if (width === 0 || height === 0) return true;
    const bitmap = this.image.toBitmap();
    const stepX = Math.max(1, Math.floor(width / 24)), stepY = Math.max(1, Math.floor(height / 24));
    for (let y = 0; y < height; y += stepY) {
      for (let x = 0; x < width; x += stepX) {
        const i = (y * width + x) * 4;
        if (bitmap[i] !== 0 || bitmap[i + 1] !== 0 || bitmap[i + 2] !== 0) return false;
      }
    }
    return true;
  }
}

function toScreenDisplay(display: Display, index: number): ScreenDisplay {
  const sf = display.scaleFactor || 1;
  const dip = { x: display.bounds.x, y: display.bounds.y, width: display.bounds.width, height: display.bounds.height };
  let input: ComputerRect;
  if (process.platform === "win32") {
    // Windows hit-tests in physical pixels of the virtual desktop; dipToScreenRect converts exactly (mixed DPI included).
    const r = screen.dipToScreenRect(null, display.bounds);
    input = { x: r.x, y: r.y, width: r.width, height: r.height };
  } else if (process.platform === "darwin") {
    input = dip;
  } else {
    input = { x: Math.round(dip.x * sf), y: Math.round(dip.y * sf), width: Math.round(dip.width * sf), height: Math.round(dip.height * sf) };
  }
  return {
    id: String(display.id), primary: display.id === screen.getPrimaryDisplay().id,
    name: display.label || `Display ${index + 1}`,
    input, dip, scaleFactor: sf,
    capture: { width: Math.max(1, Math.round(dip.width * sf)), height: Math.max(1, Math.round(dip.height * sf)) },
  };
}

/**
 * One desktopCapturer call for all requested displays. The thumbnail size is the largest requested one (the capturer applies a single size to
 * every source and keeps the aspect ratio), so asking for the size the model will see avoids grabbing and resizing a full 4K frame.
 */
async function grabSources(displays: ScreenDisplay[], hints: Array<GrabHint | undefined>): Promise<Frame[]> {
  const sizes = displays.map((d, i) => hints[i]?.size ?? d.capture);
  const thumbnailSize = { width: Math.max(...sizes.map(s => s.width)), height: Math.max(...sizes.map(s => s.height)) };
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    let sources;
    try { sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize, fetchWindowIcons: false }); }
    catch (error) { lastError = error instanceof Error ? error.message : String(error); continue; }
    const all = screen.getAllDisplays();
    const frames: Frame[] = [];
    for (const display of displays) {
      const index = all.findIndex(d => String(d.id) === display.id);
      const source = sources.find(s => s.display_id === display.id) ?? (sources.length === 1 ? sources[0] : sources[index]);
      if (!source || source.thumbnail.isEmpty()) break;
      frames.push(new NativeFrame(source.thumbnail));
    }
    if (frames.length === displays.length) return frames;
    lastError = "the capturer returned an empty image";
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  throw new ComputerError("DRIVER", `Screen capture failed: ${lastError || "no screen source"}.`);
}

export function electronScreen(): ScreenEnv {
  return {
    displays() {
      const all = screen.getAllDisplays().map(toScreenDisplay);
      return all.sort((a, b) => Number(b.primary) - Number(a.primary));
    },
    onChange(listener) {
      screen.on("display-added", listener);
      screen.on("display-removed", listener);
      screen.on("display-metrics-changed", listener);
      return { dispose() { screen.off("display-added", listener); screen.off("display-removed", listener); screen.off("display-metrics-changed", listener); } };
    },
    async grab(display, hint) {
      const [frame] = await grabSources([display], [hint]);
      return frame;
    },
    grabMany: (displays, hints) => grabSources(displays, hints ?? []),
    compose: (parts, size) => NativeFrame.compose(parts, size),
  };
}
