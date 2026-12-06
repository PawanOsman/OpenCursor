/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Drag-and-drop reordering for the sidebar lists (folder groups, pinned chats): a small hook around the HTML5 drag events plus
// the keyboard alternative (Alt+Up / Alt+Down). One kind of list per hook instance; a drag of another kind (or a file drop) is
// ignored. The hook only computes and reports the move: the owner persists it.
import * as React from "react";
import { REORDER_MIME } from "../../../shared/dragKinds";
import { dropIndex } from "./sidebarModel";

export type ReorderKind = "group" | "pin";
export type DropPosition = "before" | "after";

export { REORDER_MIME };

/** The drag in flight. The dataTransfer payload is unreadable during dragover, so the kind and id live here. */
let activeDrag: { kind: ReorderKind; id: string } | undefined;

/** Where the rows of a list sit when a drag starts (viewport tops) and how much room each takes (distance to the next row). */
export interface ReorderLayout { tops: ReadonlyMap<string, number>; strides: ReadonlyMap<string, number> }

/**
 * How far (px, vertical) each row slides while `dragged` hovers `over`, so the neighbours make room and the dragged row
 * sits in the slot it would land in. Rows that stay put are absent. Pure: the hook feeds it measured layout.
 */
export function computeShifts(ids: readonly string[], dragged: string, over: string, position: DropPosition, layout: ReorderLayout): Map<string, number> {
  const shifts = new Map<string, number>();
  const from = ids.indexOf(dragged);
  if (from < 0 || dragged === over || !ids.includes(over)) return shifts;
  const target = dropIndex(ids, dragged, over, position);
  if (target === from) return shifts;
  const next = ids.filter(id => id !== dragged);
  next.splice(target, 0, dragged);
  let at = layout.tops.get(ids[0]);
  if (at === undefined) return shifts;
  for (const id of next) {
    const top = layout.tops.get(id);
    const stride = layout.strides.get(id);
    if (top === undefined || stride === undefined) return new Map();
    const delta = Math.round(at - top);
    if (delta !== 0) shifts.set(id, delta);
    at += stride;
  }
  return shifts;
}

const prefersReducedMotion = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const flipElements = (kind: ReorderKind) => [...document.querySelectorAll<HTMLElement>(`[data-flip-kind="${kind}"]`)];
const translateY = (el: HTMLElement) => { const raw = getComputedStyle(el).translate; const part = raw && raw !== "none" ? raw.split(/\s+/)[1] : undefined; const value = part ? parseFloat(part) : 0; return Number.isFinite(value) ? value : 0; };

export interface UseReorderOptions {
  kind: ReorderKind;
  /** Ids in the displayed order (only the ones that can move). */
  ids: readonly string[];
  enabled: boolean;
  /** The dragged id and the index it ends up at. */
  onMove(id: string, targetIndex: number): void;
  /** Spoken name of an item. */
  describe(id: string): string;
  announce(message: string): void;
  /** Id of the element holding the "Press Alt+Up or Alt+Down to move" hint. */
  hintId: string;
  /** Element whose vertical middle decides before/after. Default: the target itself. */
  probe?(target: HTMLElement): HTMLElement;
}

export interface ReorderHandleProps {
  draggable: true;
  "aria-roledescription": "draggable";
  "aria-describedby": string;
  onDragStart(event: React.DragEvent<HTMLElement>): void;
  onDragEnd(event: React.DragEvent<HTMLElement>): void;
  onKeyDown(event: React.KeyboardEvent<HTMLElement>): void;
}

export interface ReorderTargetProps {
  onDragOver(event: React.DragEvent<HTMLElement>): void;
  onDragLeave(event: React.DragEvent<HTMLElement>): void;
  onDrop(event: React.DragEvent<HTMLElement>): void;
}

export interface Reorder {
  dragging: string | undefined;
  indicator: { id: string; position: DropPosition } | undefined;
  /** Spread on the drag handle (the element the user grabs). Undefined when reordering is not available. */
  handleProps(id: string): ReorderHandleProps | undefined;
  /** Spread on the element a drag can be dropped on. */
  targetProps(id: string): ReorderTargetProps | undefined;
  /** CSS class of the drop indicator for a target ("dk-drop-before", "dk-drop-after" or ""). */
  indicatorClass(id: string): string;
  /** Vertical slide (px) of a row while a drag is hovering a target; 0 when it stays. */
  shiftOf(id: string): number;
  canMove(id: string, delta: -1 | 1): boolean;
  move(id: string, delta: -1 | 1): void;
}

export function useReorder(options: UseReorderOptions): Reorder {
  const { kind, enabled } = options;
  const [dragging, setDragging] = React.useState<string>();
  const [indicator, setIndicator] = React.useState<{ id: string; position: DropPosition }>();
  const latest = React.useRef(options);
  latest.current = options;
  const dropped = React.useRef(false);
  const layoutRef = React.useRef<ReorderLayout | undefined>(undefined);
  const pending = React.useRef<{ first: Map<string, number>; key: string; dragged?: string; at: number } | undefined>(undefined);
  const orderKey = options.ids.join("\u0000");
  const settleRun = React.useRef(0);
  const indicatorRef = React.useRef<{ id: string; position: DropPosition } | undefined>(undefined);
  const scrollRef = React.useRef<{ el: HTMLElement; start: number } | undefined>(undefined);
  const dragTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const measureTops = () => { const tops = new Map<string, number>(); for (const el of flipElements(kind)) if (el.dataset.flipId) tops.set(el.dataset.flipId, el.getBoundingClientRect().top); return tops; };
  // Remember where everything is right now (transforms included) so the next layout can slide from there (FLIP).
  const snapshot = (dragged?: string) => { if (typeof document === "undefined") return; pending.current = { first: measureTops(), key: latest.current.ids.join("\u0000"), dragged, at: Date.now() }; };
  const measureLayout = (): ReorderLayout | undefined => {
    const ids = latest.current.ids;
    const els = new Map(flipElements(kind).map(el => [el.dataset.flipId ?? "", el] as const));
    const tops = new Map<string, number>(), strides = new Map<string, number>();
    for (const id of ids) { const el = els.get(id); if (!el) return undefined; tops.set(id, el.getBoundingClientRect().top - translateY(el)); }
    ids.forEach((id, index) => {
      const next = ids[index + 1];
      strides.set(id, next ? tops.get(next)! - tops.get(id)! : els.get(id)!.getBoundingClientRect().height);
    });
    return { tops, strides };
  };
  const shifts = React.useMemo(
    () => dragging && indicator && layoutRef.current ? computeShifts(options.ids, dragging, indicator.id, indicator.position, layoutRef.current) : new Map<string, number>(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ids are keyed by their joined order
    [dragging, indicator, orderKey]);

  // After a reorder lands (drop, menu or Alt+Arrow) the rows slide from where they were to where they are now.
  React.useLayoutEffect(() => {
    const job = pending.current;
    if (!job) return;
    // The owner may persist the move through slow IPC, so give the new order a while to arrive before giving up on the slide.
    if (job.key === orderKey) { if (Date.now() - job.at > 5000) pending.current = undefined; return; }
    pending.current = undefined;
    const els = flipElements(kind);
    const animate = !prefersReducedMotion();
    const settle = ++settleRun.current;
    els.forEach(el => { el.style.transition = "none"; });
    const moves = els.map(el => ({ el, delta: (job.first.get(el.dataset.flipId ?? "") ?? NaN) - el.getBoundingClientRect().top, id: el.dataset.flipId }));
    for (const { el, delta, id } of moves) {
      if (!animate || typeof el.animate !== "function") continue;
      if (Number.isFinite(delta) && Math.abs(delta) > 0.5) el.animate([{ transform: `translateY(${delta}px)` }, { transform: "translateY(0)" }], { duration: 240, easing: "cubic-bezier(0.2, 0, 0, 1)" });
      else if (id === job.dragged) el.animate([{ scale: "1.02", opacity: 0.7 }, { scale: "1", opacity: 1 }], { duration: 200, easing: "ease-out" });
    }
    // A newer settle owns the inline transition; only the latest one restores it.
    requestAnimationFrame(() => { if (settleRun.current === settle) els.forEach(el => { el.style.transition = ""; }); });
  });

  const clear = React.useCallback(() => {
    clearTimeout(dragTimer.current);
    indicatorRef.current = undefined;
    setDragging(undefined); setIndicator(undefined);
    if (activeDrag?.kind === kind) activeDrag = undefined;
  }, [kind]);
  const showIndicator = (next: { id: string; position: DropPosition } | undefined) => {
    const previous = indicatorRef.current;
    if (previous?.id === next?.id && previous?.position === next?.position) return;
    indicatorRef.current = next;
    setIndicator(next);
  };
  React.useEffect(() => { if (!enabled) clear(); }, [enabled, clear]);
  // Escape cancels a drag natively (dragend without a drop); this also covers a drag that never ends because the list changed.
  React.useEffect(() => clear, [clear]);

  const positionOf = (event: React.DragEvent<HTMLElement>): DropPosition => {
    const target = event.currentTarget;
    const rect = (latest.current.probe?.(target) ?? target).getBoundingClientRect();
    // Compare against where the row sits without its slide, or the half-way line would move under the pointer.
    const top = rect.top - translateY(target);
    // Hysteresis: once a half is chosen for this row, the pointer must cross a quarter of the row past the middle to switch,
    // or the previewed slot flips back and forth while the rows slide under a still pointer.
    const shown = indicatorRef.current;
    const previous = shown && shown.id === (target as HTMLElement).dataset.flipId ? shown.position : undefined;
    const middle = top + rect.height / 2, band = rect.height / 4;
    if (previous === "before") return event.clientY < middle + band ? "before" : "after";
    if (previous === "after") return event.clientY > middle - band ? "after" : "before";
    return event.clientY < middle ? "before" : "after";
  };

  /**
   * Which slot the pointer is over, decided from the layout measured when the drag began, never from the rows as they are drawn now:
   * they slide to make room, and a decision taken from a moving row feeds back into itself (the lag and flicker of a live preview).
   * Undefined when no usable layout exists (the caller falls back to the row under the pointer).
   */
  const slotAt = (clientY: number): { id: string; position: DropPosition } | null | undefined => {
    const layout = layoutRef.current, ids = latest.current.ids;
    if (!layout || !activeDrag || !ids.length) return undefined;
    const scrolled = scrollRef.current ? scrollRef.current.el.scrollTop - scrollRef.current.start : 0;
    const y = clientY + scrolled;
    if (!ids.some(id => (layout.strides.get(id) ?? 0) > 0)) return undefined;
    let index = ids.findIndex(id => y < (layout.tops.get(id) ?? 0) + (layout.strides.get(id) ?? 0));
    if (index < 0) index = ids.length - 1;
    const id = ids[index];
    if (id === activeDrag.id) return null;
    const top = layout.tops.get(id) ?? 0, height = layout.strides.get(id) ?? 0;
    const middle = top + height / 2, band = height / 6;
    const shown = indicatorRef.current;
    const previous = shown?.id === id ? shown.position : undefined;
    const position: DropPosition = previous === "before" ? (y < middle + band ? "before" : "after") : previous === "after" ? (y > middle - band ? "after" : "before") : y < middle ? "before" : "after";
    return { id, position };
  };

  const canMove = (id: string, delta: -1 | 1) => {
    const ids = latest.current.ids;
    const at = ids.indexOf(id);
    return latest.current.enabled && at >= 0 && at + delta >= 0 && at + delta < ids.length;
  };
  const move = (id: string, delta: -1 | 1) => {
    if (!canMove(id, delta)) return;
    const { ids, onMove, describe, announce } = latest.current;
    const target = ids.indexOf(id) + delta;
    snapshot(id);
    onMove(id, target);
    announce(`${describe(id)} moved to position ${target + 1} of ${ids.length}`);
  };

  const handleProps = (id: string): ReorderHandleProps | undefined => !enabled ? undefined : {
    draggable: true,
    "aria-roledescription": "draggable",
    "aria-describedby": options.hintId,
    onDragStart: event => {
      // A drag that starts on an input (inline rename) or a nested control belongs to that control.
      event.stopPropagation();
      activeDrag = { kind, id };
      dropped.current = false;
      layoutRef.current = measureLayout();
      const scroller = (event.currentTarget as HTMLElement).closest<HTMLElement>(".dk-threads");
      scrollRef.current = scroller ? { el: scroller, start: scroller.scrollTop } : undefined;
      try { event.dataTransfer.effectAllowed = "move"; } catch { /* ignore */ }
      try { event.dataTransfer.setData(REORDER_MIME, JSON.stringify({ kind, id })); } catch { /* some hosts refuse custom types */ }
      // Lift the row only after the browser has captured the drag image, or the ghost comes out faded with a shadow.
      clearTimeout(dragTimer.current);
      dragTimer.current = setTimeout(() => { if (activeDrag?.kind === kind && activeDrag.id === id) setDragging(id); }, 0);
      latest.current.announce(`Picked up ${latest.current.describe(id)}`);
    },
    onDragEnd: () => {
      if (!dropped.current && activeDrag?.id === id) latest.current.announce("Cancelled");
      clear();
    },
    onKeyDown: event => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        move(id, event.key === "ArrowUp" ? -1 : 1);
      }
    },
  };

  // The dragged row itself accepts too: once its neighbours slide, the pointer ends up over the dragged row's new slot.
  const accepts = (id: string) => !!activeDrag && activeDrag.kind === kind && latest.current.enabled && latest.current.ids.includes(activeDrag.id) && latest.current.ids.includes(id);

  const targetProps = (id: string): ReorderTargetProps | undefined => !enabled ? undefined : {
    onDragOver: event => {
      if (!accepts(id)) return;
      event.preventDefault();
      try { event.dataTransfer.dropEffect = "move"; } catch { /* a drag without a usable DataTransfer still works */ }
      const slot = slotAt(event.clientY);
      if (slot !== undefined) { showIndicator(slot ?? undefined); return; }
      // Over the dragged row: keep whatever slot is previewed.
      if (activeDrag!.id === id) return;
      showIndicator({ id, position: positionOf(event) });
    },
    onDragLeave: event => {
      // Moving between rows of this list (including the sliding dragged row) is not leaving; the next dragover decides.
      const next = event.relatedTarget;
      if (next instanceof Element && (event.currentTarget.contains(next) || next.closest(`[data-flip-kind="${kind}"]`))) return;
      if (indicatorRef.current?.id === id && !layoutRef.current) showIndicator(undefined);
    },
    onDrop: event => {
      if (!accepts(id)) return;
      event.preventDefault();
      event.stopPropagation();
      const dragged = activeDrag!.id;
      // A drop on the dragged row commits the previewed slot.
      const slot = slotAt(event.clientY);
      const hit = slot !== undefined ? slot : dragged === id ? indicatorRef.current : { id, position: positionOf(event) };
      dropped.current = true;
      const { ids, onMove, describe, announce } = latest.current;
      const target = hit ? dropIndex(ids, dragged, hit.id, hit.position) : ids.indexOf(dragged);
      const stays = target === ids.indexOf(dragged);
      if (!stays) snapshot(dragged);
      clear();
      if (stays) { announce(`${describe(dragged)} stays at position ${target + 1} of ${ids.length}`); return; }
      onMove(dragged, target);
      announce(`${describe(dragged)} moved to position ${target + 1} of ${ids.length}`);
    },
  };

  return {
    dragging, indicator, handleProps, targetProps, canMove, move, shiftOf: id => shifts.get(id) ?? 0,
    indicatorClass: id => indicator?.id === id ? (indicator.position === "before" ? "dk-drop-before" : "dk-drop-after") : "",
  };
}
