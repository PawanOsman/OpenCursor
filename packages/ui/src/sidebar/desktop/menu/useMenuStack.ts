/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// State machine of a hierarchical menu: which submenus are open, the active row per level, hover intent with the
// safe triangle, type-ahead and keyboard navigation. Flyout and drill modes share it (drill just renders the
// deepest level with a "back" header row).
import * as React from "react";
import { inSafeTriangle } from "./menuGeometry";
import { SUBMENU_TIMING, type Box, type DkMenuItem, type DkSubmenuItem, type Point } from "./menuTypes";

export type CloseReason = "outside" | "select" | "escape";

export const isSub = (item: DkMenuItem | undefined): item is DkSubmenuItem => item?.kind === "submenu";
const isRow = (item: DkMenuItem | undefined) => !!item && item.kind !== "label" && item.kind !== "separator";
export const isEnabled = (item: DkMenuItem | undefined) => isRow(item) && !(item && "disabled" in item && item.disabled);

/** Narrow windows and touch devices drill in instead of opening flyouts. */
export function useDrillMode(): boolean {
  const read = () => {
    try {
      if (typeof innerWidth === "number" && innerWidth <= SUBMENU_TIMING.drillMaxWidth) return true;
      return typeof matchMedia === "function" && !!matchMedia("(pointer: coarse)").matches;
    } catch { return false; }
  };
  const [drill, setDrill] = React.useState(read);
  React.useEffect(() => {
    const update = () => setDrill(read());
    addEventListener("resize", update);
    let query: MediaQueryList | undefined;
    try { query = typeof matchMedia === "function" ? matchMedia("(pointer: coarse)") : undefined; query?.addEventListener?.("change", update); } catch { query = undefined; }
    return () => { removeEventListener("resize", update); query?.removeEventListener?.("change", update); };
  }, []);
  return drill;
}

const withBackHeader = (items: DkMenuItem[], title: string, back: () => void): DkMenuItem[] =>
  [{ label: title, icon: "chevL", keepOpen: true, onSelect: back }, { kind: "separator" }, ...items];

export interface MenuStackOptions {
  onClose(reason: CloseReason): void;
  /** Rect and side of the flyout opened by a row of `depth` (for the safe triangle). */
  childGeometry(depth: number): { box: Box; side: "right" | "left" } | null;
}

export function useMenuStack(root: DkMenuItem[], { onClose, childGeometry }: MenuStackOptions) {
  const drill = useDrillMode();
  const [openPath, setOpenPath] = React.useState<number[]>([]);
  const [activeAt, setActiveAt] = React.useState<number[]>([]);
  const timer = React.useRef(0);
  const pointer = React.useRef<Point>({ x: 0, y: 0 });
  const apex = React.useRef<Point | null>(null);
  const lastMove = React.useRef(0);
  const typed = React.useRef({ buffer: "", timer: 0 });

  const pop = () => setOpenPath(path => path.slice(0, -1));
  const decorate = (items: DkMenuItem[], depth: number, title: string) => drill && depth > 0 ? withBackHeader(items, title, pop) : items;
  // Lists of every open level; an out-of-date path (items changed under an open submenu) simply stops early.
  const lists: DkMenuItem[][] = [root];
  const titles: string[] = [""];
  for (const index of openPath) {
    const item = lists[lists.length - 1][index];
    if (!isSub(item) || item.disabled) break;
    lists.push(decorate(item.items, lists.length, item.label));
    titles.push(item.label);
  }
  const depth = lists.length - 1;
  // Timer callbacks fire after a delay: they read the freshest lists and geometry through this ref, not their render's closure.
  const latest = React.useRef({ lists, childGeometry });
  latest.current = { lists, childGeometry };
  const open = openPath.slice(0, depth);
  const active = (d: number) => activeAt[d] ?? -1;
  const firstRow = (list: DkMenuItem[], d: number) => {
    const from = drill && d > 0 ? 2 : 0;
    for (let i = from; i < list.length; i++) if (isEnabled(list[i])) return i;
    return -1;
  };

  const clearTimer = () => { if (timer.current) { clearTimeout(timer.current); timer.current = 0; } };
  React.useEffect(() => () => { clearTimer(); clearTimeout(typed.current.timer); }, []);
  const later = (fn: () => void, ms: number) => { clearTimer(); timer.current = window.setTimeout(() => { timer.current = 0; fn(); }, ms); };

  // A switch decided while the pointer heads for the flyout waits; it is dropped (re-armed) as long as the pointer keeps travelling inside the safe triangle.
  const laterUnlessTravelling = (d: number, act: () => void) => {
    const check = () => {
      if (pointerInTriangle(d) && Date.now() - lastMove.current < SUBMENU_TIMING.travelMs) { timer.current = window.setTimeout(check, SUBMENU_TIMING.travelMs); return; }
      timer.current = 0;
      act();
    };
    later(check, SUBMENU_TIMING.graceMs);
  };
  const setActive = (d: number, index: number) => setActiveAt(previous => {
    if ((previous[d] ?? -1) === index) return previous;
    const next = previous.slice();
    for (let i = 0; i < d; i++) next[i] ??= -1;
    next[d] = index;
    return next;
  });
  const openSub = (d: number, index: number, focusFirst: boolean) => {
    const item = latest.current.lists[d]?.[index];
    if (!isSub(item) || item.disabled) return;
    clearTimer();
    apex.current = { ...pointer.current };
    setOpenPath(path => path[d] === index && path.length === d + 1 ? path : [...path.slice(0, d), index]);
    const child = decorate(item.items, d + 1, item.label);
    setActiveAt(previous => {
      const next = previous.slice(0, d + 1);
      for (let i = 0; i < d; i++) next[i] ??= -1;
      next[d] = index;
      next[d + 1] = focusFirst ? firstRow(child, d + 1) : -1;
      return next;
    });
  };
  const closeBelow = (d: number) => setOpenPath(path => path.length > d ? path.slice(0, d) : path);

  const choose = (d: number, index: number) => {
    const item = lists[d]?.[index];
    if (!item || !isEnabled(item)) return;
    if (item.kind === "submenu") { openSub(d, index, true); return; }
    if (item.kind === "label" || item.kind === "separator") return;
    item.onSelect();
    if (!("keepOpen" in item && item.keepOpen)) onClose("select");
  };

  const pointerInTriangle = (d: number) => {
    const geometry = latest.current.childGeometry(d), from = apex.current;
    return !!geometry && !!from && geometry.box.right > geometry.box.left && inSafeTriangle(pointer.current, from, geometry.box, geometry.side);
  };

  const hoverRow = (d: number, index: number, item: DkMenuItem) => {
    if (isEnabled(item)) setActive(d, index);
    if (drill) return;
    const childOpen = depth > d;
    if (item.kind === "submenu" && !item.disabled) {
      if (childOpen && open[d] === index) { clearTimer(); return; }
      if (childOpen && pointerInTriangle(d)) laterUnlessTravelling(d, () => openSub(d, index, false));
      else later(() => openSub(d, index, false), SUBMENU_TIMING.openDelayMs);
    } else if (childOpen) {
      if (pointerInTriangle(d)) laterUnlessTravelling(d, () => closeBelow(d));
      else { clearTimer(); closeBelow(d); }
    } else clearTimer();
  };
  const moveRow = (d: number, index: number, event: React.MouseEvent) => {
    pointer.current = { x: event.clientX, y: event.clientY };
    lastMove.current = Date.now();
    if (open[d] === index && depth > d) apex.current = { ...pointer.current };
  };
  const moveSurface = (event: React.MouseEvent) => { pointer.current = { x: event.clientX, y: event.clientY }; lastMove.current = Date.now(); };
  const clickRow = (d: number, index: number) => { clearTimer(); choose(d, index); };

  const typeahead = (key: string) => {
    const list = lists[depth], t = typed.current;
    clearTimeout(t.timer);
    t.buffer += key.toLowerCase();
    t.timer = window.setTimeout(() => { t.buffer = ""; }, SUBMENU_TIMING.typeaheadMs);
    const rows = list.map((item, index) => ({ item, index })).filter(({ item, index }) => isEnabled(item) && !(drill && depth > 0 && index === 0));
    if (!rows.length) return;
    const cycling = [...t.buffer].every(char => char === t.buffer[0]);
    const needle = cycling ? t.buffer[0] : t.buffer;
    const at = rows.findIndex(({ index }) => index === active(depth));
    const start = at < 0 ? 0 : cycling ? at + 1 : at;
    for (let k = 0; k < rows.length; k++) {
      const { item, index } = rows[(start + k) % rows.length];
      if ("label" in item && item.label.toLowerCase().startsWith(needle)) { setActive(depth, index); return; }
    }
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const list = lists[depth];
    // In drill mode index 0 of a deeper level is the "back" header: never a target of move/Home/End.
    const rows = list.map((item, index) => ({ item, index })).filter(({ item, index }) => isEnabled(item) && !(drill && depth > 0 && index === 0)).map(({ index }) => index);
    const here = active(depth);
    const move = (delta: number) => {
      if (!rows.length) return;
      const at = rows.indexOf(here);
      setActive(depth, rows[(at + delta + rows.length) % rows.length]);
    };
    const stop = () => { event.preventDefault(); event.stopPropagation(); event.nativeEvent?.stopImmediatePropagation?.(); };
    switch (event.key) {
      case "ArrowDown": stop(); move(1); return;
      case "ArrowUp": stop(); move(-1); return;
      case "Home": stop(); setActive(depth, rows[0] ?? -1); return;
      case "End": stop(); setActive(depth, rows[rows.length - 1] ?? -1); return;
      case "ArrowRight": if (isSub(list[here])) { stop(); openSub(depth, here, true); } return;
      case "ArrowLeft": if (depth > 0) { stop(); pop(); } return;
      case "Escape": stop(); if (depth > 0) pop(); else onClose("escape"); return;
      case "Tab": event.preventDefault(); onClose("escape"); return;
      case "Enter": event.preventDefault(); if (here >= 0) choose(depth, here); return;
      case " ":
        event.preventDefault();
        if (typed.current.buffer) typeahead(" "); else if (here >= 0) choose(depth, here);
        return;
      default:
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); typeahead(event.key); }
    }
  };

  return { drill, lists, titles, depth, open, active, setActive, hoverRow, moveRow, moveSurface, clickRow, onKeyDown, cancelTimer: clearTimer, closeBelow };
}
