/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Layout menu of a pane: move the dock, fill the workbench or arrange, reset sizes.
import * as React from "react";
import { DkMenu, type DkMenuItem } from "../Menu";
import type { DockPosition } from "../types";
import type { DockContextValue } from "./dockContext";

interface Props {
  anchor: React.RefObject<HTMLElement | null>;
  dock: DockContextValue;
  expanded: boolean;
  onExpand(): void;
  onClose(reason?: "outside" | "select" | "escape"): void;
  /** Opened by hovering: it closes again once the pointer leaves both the button and the menu. */
  hover: boolean;
}

const MOVES: { position: DockPosition; label: string; icon: "dockRight" | "dockLeft" | "dockTop" | "dockBottom" }[] = [
  { position: "right", label: "Move to right", icon: "dockRight" },
  { position: "left", label: "Move to left", icon: "dockLeft" },
  { position: "top", label: "Move to top", icon: "dockTop" },
  { position: "bottom", label: "Move to bottom", icon: "dockBottom" },
];

export function PaneLayoutMenu({ anchor, dock, expanded, onExpand, onClose, hover }: Props) {
  React.useEffect(() => {
    if (!hover) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onMove = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const inside = !!target && (!!anchor.current?.contains(target) || !!target.closest(".dk-menu"));
      if (inside) { if (timer) { clearTimeout(timer); timer = undefined; } }
      else if (!timer) timer = setTimeout(() => onClose("outside"), 250);
    };
    document.addEventListener("pointermove", onMove);
    return () => { document.removeEventListener("pointermove", onMove); if (timer) clearTimeout(timer); };
  }, [hover, anchor, onClose]);

  const items: DkMenuItem[] = [
    { kind: "label", text: "Dock position" },
    ...MOVES.map(move => ({ kind: "radio" as const, label: move.label, checked: dock.position === move.position, onSelect: () => dock.setPosition(move.position) })),
    { kind: "separator" },
    { label: expanded ? "Arrange with chat" : "Fill workbench", icon: expanded ? "panelSplit" : "panelFill", shortcut: "Ctrl+Shift+\\", onSelect: onExpand },
    { label: "Reset pane layout", icon: "reset", onSelect: dock.resetLayout },
  ];
  return <DkMenu anchor={anchor} items={items} onClose={onClose} align="end" label="Pane layout" minWidth={200} />;
}
