/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// A draggable, keyboard accessible separator. The caller reports positions
// as a signed delta in px along the separator's axis from where the drag began.
// While a drag runs the native browser view is hidden (acquireOverlay), otherwise
// it would swallow the pointer events.
import * as React from "react";
import { acquireOverlay } from "../overlay";
import { KEY_STEP } from "./layout";

export interface SplitterProps {
  /** "vertical" is a vertical bar that moves left/right. */
  orientation: "vertical" | "horizontal";
  label: string;
  className?: string;
  style?: React.CSSProperties;
  value?: number;
  min?: number;
  max?: number;
  /** Snapshot whatever the drag needs; called before onDrag (also for key presses). */
  onDragStart(): void;
  /** Total movement in px since onDragStart (positive = right/down). */
  onDrag(delta: number): void;
  onReset(): void;
}

export function Splitter({ orientation, label, className, style, value, min, max, onDragStart, onDrag, onReset }: SplitterProps) {
  const vertical = orientation === "vertical";
  const drag = React.useRef<{ start: number; id: number; release: () => void } | null>(null);
  const [dragging, setDragging] = React.useState(false);

  const end = React.useCallback(() => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    current.release();
    setDragging(false);
  }, []);

  React.useEffect(() => {
    addEventListener("blur", end);
    return () => { removeEventListener("blur", end); end(); };
  }, [end]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
    drag.current = { start: vertical ? event.clientX : event.clientY, id: event.pointerId, release: acquireOverlay() };
    setDragging(true);
    onDragStart();
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || event.pointerId !== current.id) return;
    onDrag((vertical ? event.clientX : event.clientY) - current.start);
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const keys = vertical ? { back: "ArrowLeft", forward: "ArrowRight" } : { back: "ArrowUp", forward: "ArrowDown" };
    if (event.key !== keys.back && event.key !== keys.forward) return;
    event.preventDefault();
    const step = KEY_STEP * (event.shiftKey ? 4 : 1);
    onDragStart();
    onDrag(event.key === keys.forward ? step : -step);
  };

  return (
    <div className={"dk-splitter " + (className ?? "")} data-orientation={orientation} data-dragging={dragging || undefined} style={style}
      role="separator" aria-orientation={orientation} aria-label={label} aria-valuenow={value !== undefined ? Math.round(value) : undefined}
      aria-valuemin={min !== undefined ? Math.round(min) : undefined} aria-valuemax={max !== undefined && Number.isFinite(max) ? Math.round(max) : undefined}
      tabIndex={0} title="Drag to resize, double-click to reset"
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
      onDoubleClick={onReset} onKeyDown={onKeyDown} />
  );
}
