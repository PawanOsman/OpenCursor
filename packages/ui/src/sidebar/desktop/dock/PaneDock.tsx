/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Renders the open panes next to the chat as direct children of .dk-workbench:
// a divider (resizes the dock) and the dock itself (columns of up to two panes).
// Every pane lives in one flat, keyed list and is positioned from a pure layout, so
// opening, closing or re-arranging panes never remounts the others (a terminal
// keeps its screen, the browser keeps its page).
import * as React from "react";
import { PANE_ORDER, type DockController, type PaneDockProps, type PaneId, type PaneOpenArg, type PaneOpenRequest } from "../types";
import { DockContext, type DockContextValue } from "./dockContext";
import {
  clampDockSize, clampSplit, columnsOf, columnWidths, defaultDockSize, dockGrowth, dockLimits, isSideDock, layoutRects, MIN_PANE,
  resizeColumns, resizeSplit, type Size,
} from "./layout";
import { PANES } from "./registry";
import { usePhoneSheetContext } from "../phone";
import { Splitter } from "./Splitter";

const ZERO: Size = { w: 0, h: 0 };
const sameSize = (a: Size, b: Size) => a.w === b.w && a.h === b.h;
const pct = (fraction: number) => `${(fraction * 100).toFixed(4)}%`;

// Memoised: the window frame renders on every streamed frame of the chat, and this part does not depend on the transcript.
export const PaneDock = React.memo(function PaneDock(props: PaneDockProps) {
  return props.controller.state.open.length === 0 ? null : <OpenDock {...props} />;
});

interface PaneHandlers { onExpand(): void; onClose(): void; onOpenPane(id: PaneId, arg?: PaneOpenArg): void }

class PaneBoundary extends React.Component<{ id: PaneId; label: string; onClose(): void; children: React.ReactNode }, { error: boolean }> {
  state = { error: false };
  static getDerivedStateFromError() { return { error: true }; }
  componentDidCatch(error: unknown) { console.error(`[dock] ${this.props.id} pane crashed`, error); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <section className="dk-pane" data-pane={this.props.id} aria-label={this.props.label}>
        <div className="dk-pane-body">
          <div className="dk-empty" role="alert">
            <span>The {this.props.label} pane stopped working.</span>
            <span className="dk-pane-fail-actions">
              <button type="button" className="btn" onClick={() => this.setState({ error: false })}>Try again</button>
              <button type="button" className="btn" onClick={this.props.onClose}>Close</button>
            </span>
          </div>
        </div>
      </section>
    );
  }
}

interface BodyProps {
  id: PaneId;
  root: string | undefined;
  expanded: boolean;
  visible: boolean;
  request: PaneOpenRequest | undefined;
  handlers: PaneHandlers;
}

/** Re-renders only when a pane's own props change, not while a splitter moves its neighbours. */
const PaneBody = React.memo(function PaneBody({ id, root, expanded, visible, request, handlers }: BodyProps) {
  const { Component, meta } = PANES[id];
  return (
    <PaneBoundary id={id} label={meta.label} onClose={handlers.onClose}>
      <Component root={root} expanded={expanded} visible={visible} request={request}
        onExpand={handlers.onExpand} onClose={handlers.onClose} onOpenPane={handlers.onOpenPane} />
    </PaneBoundary>
  );
});

function OpenDock({ controller, root }: PaneDockProps) {
  const { state } = controller;
  const { open, position, size: storedSize } = state;
  // On a phone one pane fills the workbench (or none, when the chat shows): see phone.ts.
  const phoneSheet = usePhoneSheetContext();
  const expanded = phoneSheet?.phone ? phoneSheet.sheet : state.expanded;
  const dockRef = React.useRef<HTMLDivElement>(null);
  const [box, setBox] = React.useState<Size>(ZERO);
  const [workbench, setWorkbench] = React.useState<Size>(ZERO);

  const controllerRef = React.useRef<DockController>(controller);
  controllerRef.current = controller;

  // The dock and its parent (.dk-workbench) are measured; splits are stored as fractions of them.
  React.useLayoutEffect(() => {
    const dock = dockRef.current, parent = dock?.parentElement;
    if (!dock || !parent) return;
    const read = () => {
      const next = { w: Math.round(dock.clientWidth), h: Math.round(dock.clientHeight) };
      const outer = { w: Math.round(parent.clientWidth), h: Math.round(parent.clientHeight) };
      setBox(previous => sameSize(previous, next) ? previous : next);
      setWorkbench(previous => sameSize(previous, outer) ? previous : outer);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(dock);
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);

  const side = isSideDock(position);
  const total = side ? workbench.w : workbench.h;
  const columns = React.useMemo(() => columnsOf(open, null), [open]);
  const rects = React.useMemo(() => layoutRects(columns, state.columnGrow, state.rowSplit, expanded, box.w > 0 && box.h > 0 ? box : undefined),
    [columns, state.columnGrow, state.rowSplit, expanded, box]);
  const dockSize = clampDockSize(storedSize ?? defaultDockSize(position, total, columns.length, open.includes("browser")), position, total, columns.length);

  const handlers = React.useMemo(() => {
    const table = {} as Record<PaneId, PaneHandlers>;
    for (const id of PANE_ORDER) {
      table[id] = {
        onExpand: () => controllerRef.current.setExpanded(controllerRef.current.state.expanded === id ? null : id),
        onClose: () => controllerRef.current.close(id),
        onOpenPane: (target, arg) => controllerRef.current.open(target, arg),
      };
    }
    return table;
  }, []);

  const context = React.useMemo<DockContextValue>(() => ({
    position,
    setPosition: next => controllerRef.current.setPosition(next),
    resetLayout: () => controllerRef.current.resetLayout(),
  }), [position]);

  // ---- divider between chat and dock
  const sizeAtStart = React.useRef(dockSize);
  const dividerLimits = dockLimits(position, total, columns.length);
  const divider = (
    <Splitter orientation={side ? "vertical" : "horizontal"} className="dk-divider" label="Resize pane area"
      value={dockSize} min={dividerLimits.min} max={dividerLimits.max}
      onDragStart={() => { sizeAtStart.current = dockSize; }}
      onDrag={delta => controllerRef.current.setSize(clampDockSize(sizeAtStart.current + dockGrowth(position, delta), position, total, columns.length))}
      onReset={() => controllerRef.current.setSize(null)} />
  );

  // ---- splitters inside the dock
  const widthsAtStart = React.useRef<number[]>([]);
  const splitAtStart = React.useRef(0.5);
  const widths = columnWidths(state.columnGrow, columns.length, box.w);
  const splitters: React.ReactNode[] = [];
  if (!expanded) {
    let x = 0;
    columns.forEach((column, index) => {
      const w = box.w > 0 ? widths[index] / box.w : 1 / columns.length;
      const left = x;
      x += w;
      if (index < columns.length - 1) {
        splitters.push(
          <Splitter key={`col-${index}`} orientation="vertical" className="dk-splitter-col" label={`Resize ${PANES[column[column.length - 1]].meta.label} and next column`}
            style={{ left: pct(x) }} value={widths[index]} min={MIN_PANE} max={widths[index] + widths[index + 1] - MIN_PANE}
            onDragStart={() => { widthsAtStart.current = columnWidths(controllerRef.current.state.columnGrow, columns.length, box.w); }}
            onDrag={delta => {
              const next = resizeColumns(widthsAtStart.current, index, delta);
              const sum = next.reduce((a, b) => a + b, 0);
              if (sum > 0) controllerRef.current.setColumnGrow(next.map(n => n / sum));
            }}
            onReset={() => {
              const equal = widths.map(width => width / (box.w || 1));
              equal[index] = equal[index + 1] = (equal[index] + equal[index + 1]) / 2;
              controllerRef.current.setColumnGrow(equal);
            }} />,
        );
      }
      if (column.length === 2) {
        const split = clampSplit(state.rowSplit[index], box.h);
        splitters.push(
          <Splitter key={`row-${index}`} orientation="horizontal" className="dk-splitter-row" label={`Resize ${PANES[column[0]].meta.label} and ${PANES[column[1]].meta.label}`}
            style={{ left: pct(left), width: pct(w), top: pct(split) }} value={split * box.h} min={MIN_PANE} max={box.h - MIN_PANE}
            onDragStart={() => { splitAtStart.current = clampSplit(controllerRef.current.state.rowSplit[index], box.h); }}
            onDrag={delta => controllerRef.current.setRowSplit(index, resizeSplit(splitAtStart.current, box.h, delta))}
            onReset={() => controllerRef.current.setRowSplit(index, null)} />,
        );
      }
    });
  }

  const dockStyle: React.CSSProperties | undefined = expanded ? undefined : side ? { flex: `0 0 ${dockSize}px`, width: dockSize } : { flex: `0 0 ${dockSize}px`, height: dockSize };

  return (
    <>
      {!expanded && divider}
      <div ref={dockRef} className="dk-dock" data-position={position} data-expanded={expanded ?? undefined} style={dockStyle} role="group" aria-label="Panes">
        <DockContext.Provider value={context}>
          {PANE_ORDER.filter(id => open.includes(id)).map(id => {
            const rect = rects[id];
            const visible = !expanded || expanded === id;
            return (
              <div key={id} className="dk-cell" data-pane-cell={id} data-visible={visible}
                style={rect ? { left: pct(rect.x), top: pct(rect.y), width: pct(rect.w), height: pct(rect.h) } : undefined}>
                <PaneBody id={id} root={root} expanded={expanded === id} visible={visible}
                  request={controller.requestFor(id)} handlers={handlers[id]} />
              </div>
            );
          })}
        </DockContext.Provider>
        {splitters}
      </div>
    </>
  );
}
