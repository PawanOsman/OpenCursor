/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { drawObject, renderAnnotations } from "./annotateRender";

/** Minimal recording 2D context: remembers the fill style in effect when text is drawn. */
function fakeContext() {
  const stack: Record<string, unknown>[] = [];
  const state: Record<string, unknown> = { fillStyle: "#ffffff", globalAlpha: 0.3 };
  const drawn: { text: string; fillStyle: unknown; alpha: unknown }[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (_t, key: string) => {
      if (key === "save") return () => { stack.push({ ...state }); };
      if (key === "restore") return () => { Object.assign(state, stack.pop()); };
      if (key === "fillText") return (text: string) => { drawn.push({ text, fillStyle: state.fillStyle, alpha: state.globalAlpha }); };
      if (key in state) return state[key];
      return () => undefined;
    },
    set: (_t, key: string, value) => { state[key] = value; return true; },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn };
}

describe("drawObject", () => {
  it("paints a stamp glyph with its own colour, never the white fill the export canvas starts with", () => {
    const { ctx, drawn } = fakeContext();
    drawObject(ctx, { id: 1, type: "stamp", at: { x: 10, y: 10 }, glyph: "★", size: 30 }, {} as CanvasImageSource, 1);
    drawObject(ctx, { id: 2, type: "stamp", at: { x: 10, y: 10 }, glyph: "✔", size: 30, color: "#3b82f6" }, {} as CanvasImageSource, 1);
    expect(drawn).toEqual([{ text: "★", fillStyle: "#ef4444", alpha: 1 }, { text: "✔", fillStyle: "#3b82f6", alpha: 1 }]);
  });
});

describe("renderAnnotations", () => {
  it("lets a zoom lens and pixelation read the annotated picture, not the untouched original", () => {
    const sources: unknown[] = [];
    class FakeCanvas {
      constructor(readonly width: number, readonly height: number) {}
      getContext() { return recording(this); }
    }
    const recording = (owner: unknown) => new Proxy({} as Record<string, unknown>, {
      get: (_t, key: string) => key === "drawImage" ? (src: unknown) => { sources.push([owner, src]); } : () => undefined,
      set: () => true,
    }) as unknown as CanvasRenderingContext2D;
    const original = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
    (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = FakeCanvas;
    try {
      const base = { tag: "base" } as unknown as CanvasImageSource;
      const style = { color: "#000", width: 2, opacity: 100, fill: false };
      const out = new FakeCanvas(100, 100).getContext() as CanvasRenderingContext2D;
      const rec: [unknown, unknown][] = [];
      sources.length = 0;
      renderAnnotations(out, [
        { id: 1, type: "blur", mode: "solid", rect: { x: 0, y: 0, width: 10, height: 10 } },
        { id: 2, type: "zoom", center: { x: 20, y: 20 }, radius: 10, factor: 2, style },
      ] as never, base, { width: 100, height: 100 }, 1);
      for (const s of sources as [unknown, unknown][]) rec.push(s);
      // The zoom draws from a FakeCanvas (the flattened copy), never straight from the original image.
      const zoomSources = rec.filter(([owner]) => owner instanceof FakeCanvas).map(([, src]) => src);
      expect(zoomSources.some(src => src instanceof FakeCanvas)).toBe(true);
      expect(rec.filter(([, src]) => src === base).length).toBe(2); // the output canvas and the flat copy each paint the base once
    } finally { (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = original; }
  });
});
