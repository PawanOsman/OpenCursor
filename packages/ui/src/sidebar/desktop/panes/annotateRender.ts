/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Canvas drawing of the annotation objects. The same function paints the on-screen canvas and the export canvas, so what the
// user sees is what is attached. All coordinates are image pixels; `scale` converts to canvas pixels.
import type { AnnObject, Rect, Style } from "./annotateModel";

export type Source = CanvasImageSource;

function applyStyle(ctx: CanvasRenderingContext2D, style: Style, scale: number): void {
  ctx.strokeStyle = style.color; ctx.fillStyle = style.color;
  ctx.lineWidth = Math.max(1, style.width * scale);
  ctx.globalAlpha = Math.max(0.05, Math.min(1, style.opacity / 100));
  ctx.lineCap = "round"; ctx.lineJoin = "round";
}

function arrowHead(ctx: CanvasRenderingContext2D, ax: number, ay: number, bx: number, by: number, size: number): void {
  const angle = Math.atan2(by - ay, bx - ax);
  ctx.beginPath();
  ctx.moveTo(bx, by);
  ctx.lineTo(bx - size * Math.cos(angle - Math.PI / 7), by - size * Math.sin(angle - Math.PI / 7));
  ctx.moveTo(bx, by);
  ctx.lineTo(bx - size * Math.cos(angle + Math.PI / 7), by - size * Math.sin(angle + Math.PI / 7));
  ctx.stroke();
}

function pixelate(ctx: CanvasRenderingContext2D, base: Source, r: Rect, scale: number, block: number): void {
  const w = Math.max(1, Math.round(r.width * scale)), h = Math.max(1, Math.round(r.height * scale));
  const small = Math.max(1, Math.round(w / block)), smallH = Math.max(1, Math.round(h / block));
  const tmp = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(small, smallH) : Object.assign(document.createElement("canvas"), { width: small, height: smallH });
  const tctx = tmp.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!tctx) return;
  tctx.imageSmoothingEnabled = true;
  tctx.drawImage(base, r.x, r.y, r.width, r.height, 0, 0, small, smallH);
  const previous = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tmp as CanvasImageSource, 0, 0, small, smallH, r.x * scale, r.y * scale, w, h);
  ctx.imageSmoothingEnabled = previous;
}

export function drawObject(ctx: CanvasRenderingContext2D, o: AnnObject, base: Source, scale: number): void {
  ctx.save();
  try {
    switch (o.type) {
      case "pen": case "highlighter": {
        applyStyle(ctx, o.style, scale);
        if (o.type === "highlighter") { ctx.globalAlpha = Math.min(ctx.globalAlpha, 0.38); ctx.lineWidth = Math.max(8, o.style.width * 3 * scale); ctx.lineCap = "butt"; ctx.globalCompositeOperation = "multiply"; }
        ctx.beginPath();
        o.points.forEach((p, i) => i === 0 ? ctx.moveTo(p.x * scale, p.y * scale) : ctx.lineTo(p.x * scale, p.y * scale));
        if (o.points.length === 1) ctx.lineTo(o.points[0].x * scale + 0.01, o.points[0].y * scale);
        ctx.stroke();
        break;
      }
      case "line": case "arrow": {
        applyStyle(ctx, o.style, scale);
        ctx.beginPath(); ctx.moveTo(o.a.x * scale, o.a.y * scale); ctx.lineTo(o.b.x * scale, o.b.y * scale); ctx.stroke();
        if (o.type === "arrow") arrowHead(ctx, o.a.x * scale, o.a.y * scale, o.b.x * scale, o.b.y * scale, Math.max(12, o.style.width * 4) * scale);
        break;
      }
      case "rect": {
        applyStyle(ctx, o.style, scale);
        const r = o.rect;
        if (o.style.fill) { ctx.globalAlpha *= 0.25; ctx.fillRect(r.x * scale, r.y * scale, r.width * scale, r.height * scale); ctx.globalAlpha = Math.max(0.05, o.style.opacity / 100); }
        ctx.strokeRect(r.x * scale, r.y * scale, r.width * scale, r.height * scale);
        break;
      }
      case "ellipse": {
        applyStyle(ctx, o.style, scale);
        const r = o.rect;
        ctx.beginPath(); ctx.ellipse((r.x + r.width / 2) * scale, (r.y + r.height / 2) * scale, Math.max(1, r.width / 2 * scale), Math.max(1, r.height / 2 * scale), 0, 0, Math.PI * 2);
        if (o.style.fill) { ctx.globalAlpha *= 0.25; ctx.fill(); ctx.globalAlpha = Math.max(0.05, o.style.opacity / 100); }
        ctx.stroke();
        break;
      }
      case "step": {
        applyStyle(ctx, o.style, scale);
        const radius = (12 + o.style.width * 1.5) * scale;
        ctx.beginPath(); ctx.arc(o.at.x * scale, o.at.y * scale, radius, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;
        ctx.fillStyle = luminance(o.style.color) > 0.6 ? "#111827" : "#ffffff";
        ctx.font = `700 ${Math.round(radius * 1.15)}px system-ui, sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(String(o.n), o.at.x * scale, o.at.y * scale + radius * 0.05);
        break;
      }
      case "text": {
        applyStyle(ctx, o.style, scale);
        ctx.font = `600 ${Math.round(o.size * scale)}px system-ui, sans-serif`; ctx.textBaseline = "top"; ctx.textAlign = "left";
        o.text.split("\n").forEach((line, i) => ctx.fillText(line, o.at.x * scale, (o.at.y + i * o.size * 1.25) * scale));
        break;
      }
      case "blur": {
        if (o.mode === "solid") { ctx.fillStyle = "#000000"; ctx.fillRect(o.rect.x * scale, o.rect.y * scale, o.rect.width * scale, o.rect.height * scale); }
        else pixelate(ctx, base, o.rect, scale, Math.max(6, Math.min(o.rect.width, o.rect.height) / 6));
        break;
      }
      case "zoom": {
        const cx = o.center.x * scale, cy = o.center.y * scale, rad = o.radius * scale;
        ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.clip();
        const src = o.radius / o.factor;
        ctx.drawImage(base, o.center.x - src, o.center.y - src, src * 2, src * 2, cx - rad, cy - rad, rad * 2, rad * 2);
        ctx.restore(); ctx.save();
        applyStyle(ctx, o.style, scale);
        ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke();
        break;
      }
      case "stamp": {
        // The export canvas is left with a white fill style, so a glyph without its own colour would vanish.
        ctx.fillStyle = o.color ?? "#ef4444"; ctx.globalAlpha = 1;
        ctx.font = `${Math.round(o.size * scale)}px "Segoe UI Emoji", "Apple Color Emoji", system-ui, sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(o.glyph, o.at.x * scale, o.at.y * scale);
        break;
      }
    }
  } finally { ctx.restore(); }
}

export function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0.5;
  const n = parseInt(m[1], 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}

/** Paints the base image and every object. `scale` = canvas pixels per image pixel. */
export function renderAnnotations(ctx: CanvasRenderingContext2D, objects: readonly AnnObject[], base: Source, size: { width: number; height: number }, scale: number, opts?: { offsetX?: number; offsetY?: number }): void {
  ctx.save();
  ctx.translate(opts?.offsetX ?? 0, opts?.offsetY ?? 0);
  ctx.drawImage(base, 0, 0, size.width, size.height, 0, 0, size.width * scale, size.height * scale);
  // Zoom lenses and pixelation sample the picture underneath them. That must be the picture as annotated so far (an earlier black-out or
  // blur stays hidden under a later lens), never the untouched original, so such objects read from a flattened copy kept in step.
  const sampled = (o: AnnObject) => o.type === "zoom" || (o.type === "blur" && o.mode !== "solid");
  let flat: Source | undefined;
  let flatCtx: CanvasRenderingContext2D | undefined;
  objects.forEach((o, i) => {
    if (!flat && sampled(o)) {
      const c = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(size.width, size.height) : Object.assign(document.createElement("canvas"), { width: size.width, height: size.height });
      flatCtx = (c as HTMLCanvasElement).getContext("2d") as CanvasRenderingContext2D | null ?? undefined;
      flat = c as Source;
      if (flatCtx) {
        flatCtx.drawImage(base, 0, 0, size.width, size.height);
        for (let j = 0; j < i; j++) drawObject(flatCtx, objects[j], flat, 1);
      }
    }
    drawObject(ctx, o, flatCtx && flat ? flat : base, scale);
    if (flatCtx && flat) drawObject(flatCtx, o, flat, 1);
  });
  ctx.restore();
}

/** Composes the final image: base + objects, cut to the crop rectangle and scaled to `outWidth` x `outHeight`. */
export function composeExport(canvas: HTMLCanvasElement, base: Source, size: { width: number; height: number }, objects: readonly AnnObject[], geometry: { source: Rect; width: number; height: number; scale: number }): void {
  canvas.width = geometry.width; canvas.height = geometry.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available");
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  renderAnnotations(ctx, objects, base, size, geometry.scale, { offsetX: -geometry.source.x * geometry.scale, offsetY: -geometry.source.y * geometry.scale });
}
