/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Footer toolbar and drawing surface of the browser annotate mode. The page itself is a native view that paints above all DOM,
// so drawing happens on a frozen, lossless capture of the page (see BrowserPane); this file owns only DOM pieces.
import * as React from "react";
import { Icon, type IconName } from "../../../shared/icons";
import {
  canRedo, canUndo, clampRectTo, COLORS, DEFAULT_STYLE, fitImage, hitTest, isDegenerate, normRect, simplifyStroke, STAMPS, TOOL_ICON, TOOL_KEYS, TOOL_LABEL, toImage, toScreen,
  type AnnAction, type AnnObject, type AnnState, type Fit, type NewObject, type Pt, type Style, type Tool,
} from "./annotateModel";
import { renderAnnotations } from "./annotateRender";
import "./browser-annotate.css";

const TOOL_ORDER: Tool[] = ["pointer", "pen", "highlighter", "line", "arrow", "rect", "ellipse", "step", "text", "blur", "eraser", "crop", "zoom", "stamp"];
const SHORTCUT: Record<Tool, string> = Object.fromEntries(Object.entries(TOOL_KEYS).map(([k, t]) => [t, k.toUpperCase()])) as Record<Tool, string>;

export interface AnnotateBarProps {
  tool: Tool; onTool(tool: Tool): void;
  style: Style; onStyle(patch: Partial<Style>): void;
  stamp: string; onStamp(glyph: string): void;
  blurMode: "pixelate" | "solid"; onBlurMode(mode: "pixelate" | "solid"): void;
  state: AnnState; dispatch(action: AnnAction): void;
  busy?: boolean; notice?: string;
  onCopy(): void; onSave(): void; onAddToChat(): void; onDone(): void;
}

/** True when a keydown should be handled as an annotate shortcut (not typing into a field). */
export function shortcutTool(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "target">): Tool | undefined {
  if (event.ctrlKey || event.metaKey || event.altKey) return undefined;
  const target = event.target as HTMLElement | null;
  if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return undefined;
  return TOOL_KEYS[event.key.toLowerCase()];
}

export function AnnotateBar(p: AnnotateBarProps) {
  const [stampsOpen, setStampsOpen] = React.useState(false);
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const [focusIndex, setFocusIndex] = React.useState(0);
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const next = (focusIndex + (event.key === "ArrowRight" ? 1 : -1) + TOOL_ORDER.length) % TOOL_ORDER.length;
    setFocusIndex(next);
    refs.current[next]?.focus();
  };
  const drawing = p.tool !== "pointer";
  const showFill = p.tool === "rect" || p.tool === "ellipse";
  return (
    <footer className="dk-browser-footer" aria-label="Annotate tools">
      <div className="dk-ann-row" role="toolbar" aria-label="Annotation tools" aria-orientation="horizontal" onKeyDown={onKeyDown}>
        {TOOL_ORDER.map((tool, i) => (
          <button
            key={tool} ref={el => { refs.current[i] = el; }} type="button" className="dk-ann-btn"
            role="radio" aria-checked={p.tool === tool} aria-pressed={p.tool === tool} data-active={p.tool === tool || undefined} tabIndex={i === focusIndex ? 0 : -1}
            aria-label={`${TOOL_LABEL[tool]} (${SHORTCUT[tool]})`} title={`${TOOL_LABEL[tool]} (${SHORTCUT[tool]})`}
            onFocus={() => setFocusIndex(i)}
            onClick={() => { p.onTool(tool); if (tool === "stamp") setStampsOpen(o => !o); else setStampsOpen(false); }}
          >
            <Icon name={TOOL_ICON[tool] as IconName} size={15} />
          </button>
        ))}
        <span className="dk-ann-sep" aria-hidden="true" />
        <button type="button" className="dk-ann-btn" aria-label="Undo (Ctrl+Z)" title="Undo (Ctrl+Z)" disabled={!canUndo(p.state)} onClick={() => p.dispatch({ type: "undo" })}><Icon name={"annUndo" as IconName} size={15} /></button>
        <button type="button" className="dk-ann-btn" aria-label="Redo (Ctrl+Shift+Z)" title="Redo (Ctrl+Shift+Z)" disabled={!canRedo(p.state)} onClick={() => p.dispatch({ type: "redo" })}><Icon name={"annRedo" as IconName} size={15} /></button>
        <button type="button" className="dk-ann-btn" aria-label="Clear all" title="Clear all" disabled={p.state.objects.length === 0 && !p.state.crop} onClick={() => p.dispatch({ type: "clear" })}><Icon name={"annClear" as IconName} size={15} /></button>
      </div>
      <div className="dk-ann-row dk-ann-row-end">
        {drawing && (
          <>
            <div className="dk-ann-colors" role="group" aria-label="Color">
              {COLORS.map(c => (
                <button key={c} type="button" className="dk-ann-swatch" style={{ background: c }} aria-label={`Color ${c}`} aria-pressed={p.style.color === c} data-active={p.style.color === c || undefined} onClick={() => p.onStyle({ color: c })} />
              ))}
              <label className="dk-ann-swatch dk-ann-custom" title="Custom color">
                <input type="color" aria-label="Custom color" value={/^#[0-9a-f]{6}$/i.test(p.style.color) ? p.style.color : "#ef4444"} onChange={e => p.onStyle({ color: e.target.value })} />
              </label>
            </div>
            <label className="dk-ann-range" title="Width"><span>Width</span><input type="range" min={1} max={16} value={p.style.width} aria-label="Width" onChange={e => p.onStyle({ width: Number(e.target.value) })} /></label>
            <label className="dk-ann-range" title="Opacity"><span>Opacity</span><input type="range" min={10} max={100} step={5} value={p.style.opacity} aria-label="Opacity" onChange={e => p.onStyle({ opacity: Number(e.target.value) })} /></label>
            {showFill && <label className="dk-ann-check"><input type="checkbox" checked={p.style.fill} onChange={e => p.onStyle({ fill: e.target.checked })} /> Fill</label>}
            {p.tool === "blur" && (
              <label className="dk-ann-check"><input type="checkbox" checked={p.blurMode === "solid"} onChange={e => p.onBlurMode(e.target.checked ? "solid" : "pixelate")} /> Solid black</label>
            )}
          </>
        )}
        {p.notice && <span className="dk-ann-notice" role="status">{p.notice}</span>}
        <button type="button" className="btn-ghost dk-ann-action" disabled={!drawing || p.busy} title="Copy image" onClick={p.onCopy}>Copy</button>
        <button type="button" className="btn-ghost dk-ann-action" disabled={!drawing || p.busy} title="Save image" onClick={p.onSave}>Save</button>
        <button type="button" className="btn-primary dk-ann-action" disabled={!drawing || p.busy} title="Attach the annotated image to the chat" onClick={p.onAddToChat}>Add to chat</button>
        <button type="button" className="btn-ghost dk-ann-action" title="Close annotate (Esc)" onClick={p.onDone}>Done</button>
      </div>
      {stampsOpen && p.tool === "stamp" && (
        <div className="dk-ann-stamps" role="listbox" aria-label="Stamps">
          {STAMPS.map(g => <button key={g} type="button" role="option" aria-selected={p.stamp === g} className="dk-ann-stamp" data-active={p.stamp === g || undefined} onClick={() => { p.onStamp(g); setStampsOpen(false); }}>{g}</button>)}
        </div>
      )}
    </footer>
  );
}

// ---------------------------------------------------------------- drawing surface

export interface AnnotateCanvasProps {
  image: HTMLImageElement; imageSize: { width: number; height: number };
  state: AnnState; dispatch(action: AnnAction): void;
  tool: Tool; style: Style; stamp: string; blurMode: "pixelate" | "solid";
}

interface Draft { kind: "stroke" | "shape"; start: Pt; points: Pt[]; current: Pt }

export function AnnotateCanvas({ image, imageSize, state, dispatch, tool, style, stamp, blurMode }: AnnotateCanvasProps) {
  const boxRef = React.useRef<HTMLDivElement>(null);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const [box, setBox] = React.useState({ width: 0, height: 0 });
  const [draft, setDraft] = React.useState<Draft | null>(null);
  const [textAt, setTextAt] = React.useState<{ at: Pt; value: string } | null>(null);
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const fit: Fit = React.useMemo(() => box.width > 0 ? fitImage(imageSize, box) : { scale: 1, offsetX: 0, offsetY: 0 }, [box, imageSize]);

  React.useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => { const r = el.getBoundingClientRect(); setBox({ width: r.width, height: r.height }); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const previewObject = React.useMemo((): AnnObject | undefined => {
    if (!draft) return undefined;
    const base = { id: -1 };
    switch (tool) {
      case "pen": case "highlighter": return { ...base, type: tool, points: draft.points, style };
      case "line": case "arrow": return { ...base, type: tool, a: draft.start, b: draft.current, style };
      case "rect": case "ellipse": return { ...base, type: tool, rect: normRect(draft.start, draft.current), style };
      case "blur": return { ...base, type: "blur", rect: normRect(draft.start, draft.current), mode: blurMode };
      case "zoom": return { ...base, type: "zoom", center: draft.start, radius: Math.max(20, Math.hypot(draft.current.x - draft.start.x, draft.current.y - draft.start.y)), factor: 2, style };
      default: return undefined;
    }
  }, [draft, tool, style, blurMode]);

  // Paint: base image + objects (+ the live shape + crop shading).
  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || box.width <= 0) return;
    canvas.width = Math.round(box.width * dpr); canvas.height = Math.round(box.height * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const objects = previewObject ? [...state.objects, previewObject] : state.objects;
    renderAnnotations(ctx, objects, image, imageSize, fit.scale * dpr, { offsetX: fit.offsetX * dpr, offsetY: fit.offsetY * dpr });
    const crop = tool === "crop" && draft ? normRect(draft.start, draft.current) : state.crop;
    if (crop) {
      const a = toScreen({ x: crop.x, y: crop.y }, fit), b = toScreen({ x: crop.x + crop.width, y: crop.y + crop.height }, fit);
      ctx.save();
      ctx.fillStyle = "rgba(0,0,0,0.5)";
      const W = canvas.width, H = canvas.height, x = a.x * dpr, y = a.y * dpr, w = (b.x - a.x) * dpr, h = (b.y - a.y) * dpr;
      ctx.fillRect(0, 0, W, y); ctx.fillRect(0, y + h, W, H - y - h); ctx.fillRect(0, y, x, h); ctx.fillRect(x + w, y, W - x - w, h);
      ctx.strokeStyle = "#ffffff"; ctx.setLineDash([6, 4]); ctx.lineWidth = 1.5 * dpr; ctx.strokeRect(x, y, w, h);
      ctx.restore();
    }
  }, [box, dpr, fit, image, imageSize, previewObject, state.objects, state.crop, tool, draft]);

  const pointOf = (event: React.PointerEvent): Pt => {
    const r = boxRef.current!.getBoundingClientRect();
    const p = toImage({ x: event.clientX - r.left, y: event.clientY - r.top }, fit);
    return { x: Math.max(0, Math.min(imageSize.width, p.x)), y: Math.max(0, Math.min(imageSize.height, p.y)) };
  };

  const onPointerDown = (event: React.PointerEvent) => {
    if (event.button !== 0 || textAt) return;
    const p = pointOf(event);
    if (tool === "eraser") { const id = hitTest(state.objects, p, 8 / fit.scale); if (id !== undefined) dispatch({ type: "remove", id }); return; }
    if (tool === "step") { dispatch({ type: "add", object: { type: "step", at: p, n: 0, style } }); return; }
    if (tool === "stamp") { dispatch({ type: "add", object: { type: "stamp", at: p, glyph: stamp, size: 28 + style.width * 3, color: style.color } }); return; }
    if (tool === "text") { setTextAt({ at: p, value: "" }); return; }
    event.currentTarget.setPointerCapture(event.pointerId);
    setDraft({ kind: tool === "pen" || tool === "highlighter" ? "stroke" : "shape", start: p, points: [p], current: p });
  };
  const onPointerMove = (event: React.PointerEvent) => {
    if (!draft) return;
    const p = pointOf(event);
    setDraft(d => d && (d.kind === "stroke" ? { ...d, points: [...d.points, p], current: p } : { ...d, current: p }));
  };
  const onPointerUp = (event: React.PointerEvent) => {
    if (!draft) return;
    const p = pointOf(event);
    const d = draft;
    setDraft(null);
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* not captured */ }
    let object: NewObject | undefined;
    switch (tool) {
      case "pen": case "highlighter": object = { type: tool, points: simplifyStroke([...d.points, p]), style }; break;
      case "line": case "arrow": object = { type: tool, a: d.start, b: p, style }; break;
      case "rect": case "ellipse": object = { type: tool, rect: normRect(d.start, p), style }; break;
      case "blur": object = { type: "blur", rect: normRect(d.start, p), mode: blurMode }; break;
      case "zoom": object = { type: "zoom", center: d.start, radius: Math.max(20, Math.hypot(p.x - d.start.x, p.y - d.start.y)), factor: 2, style }; break;
      case "crop": { const rect = clampRectTo(normRect(d.start, p), imageSize.width, imageSize.height); dispatch({ type: "crop", rect: rect.width >= 4 && rect.height >= 4 ? rect : undefined }); return; }
    }
    if (object && !isDegenerate({ ...object, id: 0 } as AnnObject)) dispatch({ type: "add", object });
  };

  const commitText = () => {
    if (textAt && textAt.value.trim()) dispatch({ type: "add", object: { type: "text", at: textAt.at, text: textAt.value, size: 16 + style.width * 2, style } });
    setTextAt(null);
  };
  const textScreen = textAt ? toScreen(textAt.at, fit) : undefined;

  return (
    <div ref={boxRef} className="dk-ann-surface" data-tool={tool} data-objects={state.objects.length} data-types={state.objects.map(o => o.type).join(",")} data-crop={state.crop ? `${Math.round(state.crop.x)},${Math.round(state.crop.y)},${Math.round(state.crop.width)},${Math.round(state.crop.height)}` : undefined}>
      <canvas
        ref={canvasRef} className="dk-ann-canvas" style={{ width: box.width, height: box.height }} role="img" aria-label="Annotated page. Draw with the tools below."
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => setDraft(null)}
      />
      {textAt && textScreen && (
        <textarea
          autoFocus className="dk-ann-text" aria-label="Annotation text" rows={2} value={textAt.value} placeholder="Type, then click away"
          style={{ left: textScreen.x, top: textScreen.y, color: style.color, fontSize: (16 + style.width * 2) * fit.scale }}
          onChange={e => setTextAt({ ...textAt, value: e.target.value })} onBlur={commitText}
          onKeyDown={e => { e.stopPropagation(); if (e.key === "Escape") setTextAt(null); else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) commitText(); }}
        />
      )}
    </div>
  );
}

export { DEFAULT_STYLE };
