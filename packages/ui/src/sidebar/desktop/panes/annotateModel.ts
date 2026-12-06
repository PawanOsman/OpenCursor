/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure model of the browser annotation tools: the object list, undo/redo, hit testing, step numbering, crop and the
// coordinate mapping between the on-screen canvas and the captured frame. No React, no canvas.

export interface Pt { x: number; y: number }
export interface Rect { x: number; y: number; width: number; height: number }
export interface Style { color: string; width: number; opacity: number; fill: boolean }

export type Tool = "pointer" | "pen" | "highlighter" | "line" | "arrow" | "rect" | "ellipse" | "step" | "text" | "blur" | "eraser" | "crop" | "zoom" | "stamp";

export type AnnObject =
  | { id: number; type: "pen" | "highlighter"; points: Pt[]; style: Style }
  | { id: number; type: "line" | "arrow"; a: Pt; b: Pt; style: Style }
  | { id: number; type: "rect" | "ellipse"; rect: Rect; style: Style }
  | { id: number; type: "step"; at: Pt; n: number; style: Style }
  | { id: number; type: "text"; at: Pt; text: string; size: number; style: Style }
  | { id: number; type: "blur"; rect: Rect; mode: "pixelate" | "solid" }
  | { id: number; type: "zoom"; center: Pt; radius: number; factor: number; style: Style }
  | { id: number; type: "stamp"; at: Pt; glyph: string; size: number; /** Colour of text-style glyphs (emoji keep their own). */ color?: string };

/** Omit that keeps the union members apart. */
export type NewObject = AnnObject extends infer T ? (T extends unknown ? Omit<T, "id"> : never) : never;

export interface AnnState { objects: AnnObject[]; undo: AnnObject[][]; redo: AnnObject[][]; crop?: Rect; nextId: number }

export const UNDO_LIMIT = 100;
export const COLORS = ["#ef4444", "#f97316", "#facc15", "#22c55e", "#3b82f6", "#a855f7", "#ffffff", "#111827"] as const;
export const DEFAULT_STYLE: Style = { color: COLORS[0], width: 4, opacity: 100, fill: false };
export const STAMPS = ["✔", "✘", "⚠", "?", "→", "★", "👍", "👎", "🔥", "💡", "🐛", "❓", "❗", "👀", "🚀", "✅", "❌", "📌", "🎯", "💬", "⏱", "🔒", "➕", "➖"] as const;

export const TOOL_KEYS: Record<string, Tool> = { v: "pointer", p: "pen", h: "highlighter", l: "line", a: "arrow", r: "rect", o: "ellipse", n: "step", t: "text", b: "blur", e: "eraser", c: "crop", z: "zoom", s: "stamp" };
export const TOOL_LABEL: Record<Tool, string> = { pointer: "Select element", pen: "Pen", highlighter: "Highlighter", line: "Line", arrow: "Arrow", rect: "Rectangle", ellipse: "Ellipse", step: "Step number", text: "Text", blur: "Blur / redact", eraser: "Eraser", crop: "Crop", zoom: "Zoom callout", stamp: "Stamp" };
export const TOOL_ICON: Record<Tool, string> = { pointer: "pointer", pen: "annPen", highlighter: "annHighlighter", line: "annLine", arrow: "annArrow", rect: "annRect", ellipse: "annEllipse", step: "annStep", text: "annText", blur: "annBlur", eraser: "annEraser", crop: "annCrop", zoom: "annZoom", stamp: "annStamp" };
/** Tools that draw on the frozen frame (everything except the live element picker). */
export const isDrawingTool = (tool: Tool): boolean => tool !== "pointer";

export function initialAnn(): AnnState { return { objects: [], undo: [], redo: [], nextId: 1 }; }

export type AnnAction =
  | { type: "add"; object: NewObject }
  | { type: "update"; id: number; patch: Partial<AnnObject>; /** Live updates while dragging do not create undo steps. */ commit?: boolean }
  | { type: "remove"; id: number }
  | { type: "undo" } | { type: "redo" } | { type: "clear" }
  | { type: "crop"; rect: Rect | undefined };

const push = (stack: AnnObject[][], snapshot: AnnObject[]): AnnObject[][] => [...stack, snapshot].slice(-UNDO_LIMIT);

/** Step badges are numbered 1..n in drawing order; removing one renumbers the rest. */
export function renumberSteps(objects: AnnObject[]): AnnObject[] {
  let n = 0;
  return objects.map(o => o.type === "step" ? { ...o, n: ++n } : o);
}

export function annReducer(state: AnnState, action: AnnAction): AnnState {
  switch (action.type) {
    case "add": {
      const object = { ...action.object, id: state.nextId } as AnnObject;
      return { ...state, objects: renumberSteps([...state.objects, object]), undo: push(state.undo, state.objects), redo: [], nextId: state.nextId + 1 };
    }
    case "update": {
      if (!state.objects.some(o => o.id === action.id)) return state;
      const objects = state.objects.map(o => o.id === action.id ? { ...o, ...action.patch, id: o.id, type: o.type } as AnnObject : o);
      return action.commit ? { ...state, objects, undo: push(state.undo, state.objects), redo: [] } : { ...state, objects };
    }
    case "remove": {
      if (!state.objects.some(o => o.id === action.id)) return state;
      return { ...state, objects: renumberSteps(state.objects.filter(o => o.id !== action.id)), undo: push(state.undo, state.objects), redo: [] };
    }
    case "undo": {
      const previous = state.undo[state.undo.length - 1];
      if (!previous) return state;
      return { ...state, objects: previous, undo: state.undo.slice(0, -1), redo: push(state.redo, state.objects) };
    }
    case "redo": {
      const next = state.redo[state.redo.length - 1];
      if (!next) return state;
      return { ...state, objects: next, redo: state.redo.slice(0, -1), undo: push(state.undo, state.objects) };
    }
    case "clear": return state.objects.length === 0 && !state.crop ? state : { ...state, objects: [], crop: undefined, undo: push(state.undo, state.objects), redo: [] };
    case "crop": return { ...state, crop: action.rect };
  }
}

export const canUndo = (s: AnnState) => s.undo.length > 0;
export const canRedo = (s: AnnState) => s.redo.length > 0;

// ---------------------------------------------------------------- geometry

export const normRect = (a: Pt, b: Pt): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });
export const clampRectTo = (r: Rect, w: number, h: number): Rect => {
  const x = Math.max(0, Math.min(w, r.x)), y = Math.max(0, Math.min(h, r.y));
  return { x, y, width: Math.max(0, Math.min(w, r.x + r.width) - x), height: Math.max(0, Math.min(h, r.y + r.height) - y) };
};
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return dist(p, { x: a.x + t * dx, y: a.y + t * dy });
}
const inRect = (p: Pt, r: Rect, pad = 0) => p.x >= r.x - pad && p.x <= r.x + r.width + pad && p.y >= r.y - pad && p.y <= r.y + r.height + pad;

/** Approximate text box: 0.6em per character. */
export const textBounds = (o: Extract<AnnObject, { type: "text" }>): Rect => {
  const lines = o.text.split("\n");
  return { x: o.at.x, y: o.at.y, width: Math.max(...lines.map(l => l.length), 1) * o.size * 0.6, height: lines.length * o.size * 1.25 };
};

/** Topmost object under `p` (image pixels); `tol` is the pick tolerance in the same unit. */
export function hitTest(objects: readonly AnnObject[], p: Pt, tol = 8): number | undefined {
  for (let i = objects.length - 1; i >= 0; i--) {
    const o = objects[i];
    switch (o.type) {
      case "pen": case "highlighter": {
        const t = tol + o.style.width / 2;
        for (let k = 1; k < o.points.length; k++) if (distToSegment(p, o.points[k - 1], o.points[k]) <= t) return o.id;
        if (o.points.length === 1 && dist(p, o.points[0]) <= t) return o.id;
        break;
      }
      case "line": case "arrow": if (distToSegment(p, o.a, o.b) <= tol + o.style.width / 2) return o.id; break;
      case "rect": case "ellipse": {
        const r = o.rect;
        if (o.type === "ellipse") {
          const cx = r.x + r.width / 2, cy = r.y + r.height / 2, rx = r.width / 2 + tol, ry = r.height / 2 + tol;
          const v = ((p.x - cx) / Math.max(rx, 1)) ** 2 + ((p.y - cy) / Math.max(ry, 1)) ** 2;
          const inner = ((p.x - cx) / Math.max(r.width / 2 - tol, 1)) ** 2 + ((p.y - cy) / Math.max(r.height / 2 - tol, 1)) ** 2;
          if (v <= 1 && (o.style.fill || inner >= 1)) return o.id;
        } else if (inRect(p, r, tol) && (o.style.fill || !inRect(p, { x: r.x + tol, y: r.y + tol, width: r.width - 2 * tol, height: r.height - 2 * tol }))) return o.id;
        break;
      }
      case "step": if (dist(p, o.at) <= 14 + o.style.width * 2 + tol) return o.id; break;
      case "text": if (inRect(p, textBounds(o), tol)) return o.id; break;
      case "blur": if (inRect(p, o.rect)) return o.id; break;
      case "zoom": if (dist(p, o.center) <= o.radius + tol) return o.id; break;
      case "stamp": if (dist(p, o.at) <= o.size / 2 + tol) return o.id; break;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------- coordinate mapping

/** The image is drawn "contain"-fitted into the canvas box; this maps a client point (relative to the box) into image pixels. */
export interface Fit { scale: number; offsetX: number; offsetY: number }
export function fitImage(image: { width: number; height: number }, box: { width: number; height: number }): Fit {
  const scale = Math.min(box.width / image.width, box.height / image.height);
  return { scale, offsetX: (box.width - image.width * scale) / 2, offsetY: (box.height - image.height * scale) / 2 };
}
export const toImage = (p: Pt, fit: Fit): Pt => ({ x: (p.x - fit.offsetX) / fit.scale, y: (p.y - fit.offsetY) / fit.scale });
export const toScreen = (p: Pt, fit: Fit): Pt => ({ x: p.x * fit.scale + fit.offsetX, y: p.y * fit.scale + fit.offsetY });

/** The rectangle the export is cut to (whole image unless cropped), and the output size capped to `maxLong` on the long side. */
export function exportGeometry(image: { width: number; height: number }, crop: Rect | undefined, maxLong = 2000): { source: Rect; width: number; height: number; scale: number } {
  const full = { x: 0, y: 0, width: image.width, height: image.height };
  const c = crop ? clampRectTo(crop, image.width, image.height) : full;
  const source = c.width >= 4 && c.height >= 4 ? c : full;
  const scale = Math.min(1, maxLong / Math.max(source.width, source.height));
  return { source, width: Math.max(1, Math.round(source.width * scale)), height: Math.max(1, Math.round(source.height * scale)), scale };
}

export const isDegenerate = (o: AnnObject): boolean => {
  switch (o.type) {
    case "pen": case "highlighter": return o.points.length < 2 && !(o.points.length === 1);
    case "line": case "arrow": return dist(o.a, o.b) < 3;
    case "rect": case "ellipse": case "blur": return o.rect.width < 3 || o.rect.height < 3;
    case "text": return o.text.trim() === "";
    default: return false;
  }
};

/** Reduces a long freehand stroke (drops points closer than `min` px to the previous kept one). */
export function simplifyStroke(points: readonly Pt[], min = 1.5): Pt[] {
  const out: Pt[] = [];
  for (const p of points) if (!out.length || dist(out[out.length - 1], p) >= min) out.push(p);
  if (points.length && out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1]);
  return out;
}

/** File name for an annotated image: annotated-<host>-<yyyymmdd-hhmmss>.png */
export function annotatedName(url: string, now = new Date(), ext = "png"): string {
  let host = "page";
  try { host = new URL(url).hostname.replace(/[^\w.-]+/g, "-") || "page"; } catch { /* keep default */ }
  const p = (n: number) => String(n).padStart(2, "0");
  return `annotated-${host}-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.${ext}`;
}
