/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The one popup menu of the desktop window (chrome menu, sidebar menus, title
// row, pane settings...). It reuses the look of the existing "More" menu
// (.more-menu) and is positioned against an anchor button instead of a wrapper,
// so it works inside clipped panes. While open it hides the native browser view.
// Items may be `kind: "submenu"`: levels open as flyouts next to their row (or drill in on narrow windows /
// touch); state and keys live in menu/useMenuStack, rendering of one level in menu/MenuLevel.
import * as React from "react";
import { createPortal } from "react-dom";
import { MenuLevel, rowId } from "./menu/MenuLevel";
import { placeFlyout, type FlyoutPlacement } from "./menu/menuGeometry";
import type { DkMenuItem } from "./menu/menuTypes";
import { useMenuStack } from "./menu/useMenuStack";
import { useOverlayLock } from "./overlay";

export type { DkMenuItem, DkSubmenuItem } from "./menu/menuTypes";

export interface DkMenuProps {
  anchor: React.RefObject<HTMLElement | null>;
  items: DkMenuItem[];
  /** `reason` is "outside" when a click elsewhere closed it (do not steal focus back then). */
  onClose(reason?: "outside" | "select" | "escape"): void;
  /** Which edge of the anchor the menu lines up with. */
  align?: "start" | "end";
  /** Open below (default), above, or beside the anchor. */
  side?: "bottom" | "top" | "right";
  minWidth?: number;
  label?: string;
}

interface RootPos { left: number; top: number; maxHeight?: number }

export function DkMenu({ anchor, items, onClose, align = "start", side = "bottom", minWidth = 190, label }: DkMenuProps) {
  const baseId = React.useId();
  const surfaces = React.useRef<(HTMLDivElement | null)[]>([]);
  const [pos, setPos] = React.useState<RootPos | null>(null);
  const [fly, setFly] = React.useState<(FlyoutPlacement | null)[]>([]);
  const stack = useMenuStack(items, {
    onClose,
    childGeometry: depth => {
      const el = surfaces.current[depth + 1], placement = fly[depth + 1];
      if (!el || !placement) return null;
      const box = el.getBoundingClientRect();
      return { box: { left: box.left, top: box.top, right: box.right, bottom: box.bottom }, side: placement.side };
    },
  });
  const { drill, lists, titles, depth, open } = stack;
  useOverlayLock(true);
  // The surface that sits at the anchor: the root, or the one shown level in drill mode.
  const anchored = drill ? depth : 0;
  const anchoredLength = lists[anchored].length;

  React.useLayoutEffect(() => {
    const el = surfaces.current[anchored], a = anchor.current;
    if (!el || !a) return;
    const place = () => {
      // scrollHeight is the natural height (the CSS max-height clips offsetHeight).
      const r = a.getBoundingClientRect(), w = el.offsetWidth, h = Math.max(el.offsetHeight, el.scrollHeight), m = 8, gap = 4;
      let left = side === "right" ? r.right + gap : align === "end" ? r.right - w : r.left;
      let top = side === "top" ? r.top - h - gap : side === "right" ? r.top : r.bottom + gap;
      let maxHeight: number | undefined;
      if (side === "bottom" && top + h > innerHeight - m) {
        if (r.top - h - gap > m) top = r.top - h - gap;
        // Too tall for either side: stay below the anchor (never cover it, e.g. the chrome bar) and scroll.
        else maxHeight = Math.max(120, innerHeight - top - m);
      }
      left = Math.max(m, Math.min(left, innerWidth - w - m));
      if (maxHeight === undefined) top = Math.max(m, Math.min(top, innerHeight - h - m));
      setPos(previous => previous && previous.left === left && previous.top === top && previous.maxHeight === maxHeight ? previous : { left, top, maxHeight });
    };
    place();
    addEventListener("resize", place);
    return () => removeEventListener("resize", place);
  }, [anchor, align, side, anchored, anchoredLength, drill]);

  // Flyouts: line each up with its opening row, flip at the viewport edge.
  const flyKey = JSON.stringify(fly);
  React.useLayoutEffect(() => {
    if (drill) { setFly(previous => previous.length ? [] : previous); return; }
    const place = () => {
      const next: (FlyoutPlacement | null)[] = [null];
      let staleFrom = Infinity;
      for (let level = 1; level <= depth; level++) {
        const el = surfaces.current[level], parent = surfaces.current[level - 1], row = document.getElementById(rowId(baseId, level - 1, open[level - 1]));
        if (!row && el) { staleFrom = Math.min(staleFrom, level - 1); }
        if (!el || !parent || !row) { next[level] = null; continue; }
        const prior = next[level - 1];
        const pr = parent.getBoundingClientRect(), rr = row.getBoundingClientRect();
        // The parent may have just moved this pass: use its computed position, not its stale DOM rect.
        const dx = prior ? prior.left - pr.left : 0, dy = prior ? prior.top - pr.top : 0;
        const parentRect = { left: pr.left + dx, right: pr.right + dx, top: pr.top + dy, bottom: pr.bottom + dy };
        const rowRect = { left: rr.left + dx, right: rr.right + dx, top: rr.top + dy, bottom: rr.bottom + dy };
        next[level] = placeFlyout(rowRect, parentRect, { width: el.offsetWidth, height: Math.max(el.offsetHeight, el.scrollHeight) }, { width: innerWidth, height: innerHeight });
      }
      setFly(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
      // A flyout whose opening row vanished would stay hidden and swallow keys: close it.
      if (staleFrom !== Infinity) stack.closeBelow(staleFrom);
    };
    place();
    addEventListener("resize", place);
    return () => removeEventListener("resize", place);
  }, [drill, depth, open.join(","), baseId, flyKey, lists[depth].length]);

  React.useEffect(() => {
    const down = (event: PointerEvent) => {
      const target = event.target as Node;
      if (surfaces.current.some(el => el?.contains(target)) || anchor.current?.contains(target)) return;
      onClose("outside");
    };
    const blur = () => onClose("outside");
    document.addEventListener("pointerdown", down, true);
    addEventListener("blur", blur);
    return () => { document.removeEventListener("pointerdown", down, true); removeEventListener("blur", blur); };
  }, [anchor, onClose]);

  // Focus follows the deepest level; closing a level hands it back to its parent.
  const ready = drill ? pos !== null : pos !== null && (depth === 0 || !!fly[depth]);
  React.useEffect(() => { surfaces.current[depth]?.focus({ preventScroll: true }); }, [depth, ready]);
  const activeNow = stack.active(depth);
  React.useEffect(() => { if (activeNow >= 0) document.getElementById(rowId(baseId, depth, activeNow))?.scrollIntoView?.({ block: "nearest" }); }, [activeNow, baseId, depth]);

  const visible = drill ? [depth] : lists.map((_, level) => level);
  return (
    <>
      {visible.map(level => {
        const sub = lists[level - 1]?.[open[level - 1]];
        const placement = fly[level];
        const style: React.CSSProperties = level === anchored
          ? { minWidth, left: pos?.left ?? 0, top: pos?.top ?? 0, maxHeight: pos?.maxHeight, visibility: pos ? "visible" : "hidden" }
          : { minWidth: (sub && sub.kind === "submenu" && sub.minWidth) || 180, left: placement?.left ?? 0, top: placement?.top ?? 0, maxHeight: placement?.maxHeight, visibility: placement ? "visible" : "hidden", zIndex: 1000 + level };
        return createPortal(
          <MenuLevel items={lists[level]} depth={level} baseId={baseId} surfaceRef={el => { surfaces.current[level] = el; }}
            label={drill && level > 0 ? titles[level] : label} labelledBy={!drill && level > 0 ? rowId(baseId, level - 1, open[level - 1]) : undefined}
            style={style} active={stack.active(level)} openIndex={open[level]} drillBack={drill && level > 0}
            onKeyDown={stack.onKeyDown} onSurfaceEnter={level > 0 ? stack.cancelTimer : undefined} onSurfaceMove={stack.moveSurface}
            onRowHover={(index, item) => stack.hoverRow(level, index, item)} onRowMove={(index, event) => stack.moveRow(level, index, event)}
            onRowClick={index => stack.clickRow(level, index)} />,
          document.body, `${baseId}-${level}`,
        );
      })}
    </>
  );
}
