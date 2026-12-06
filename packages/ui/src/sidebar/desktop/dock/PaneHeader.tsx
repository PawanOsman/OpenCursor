/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The one header every pane uses: icon + title (or a `lead` such as a tab strip),
// pane actions, then Expand and Close. Hovering Expand for a moment (or ArrowDown on
// it) opens the layout menu; clicking it fills / releases the workbench.
import * as React from "react";
import { Icon } from "../../../shared/icons";
import type { PaneHeaderProps } from "../types";
import { useDockContext } from "./dockContext";
import { PaneLayoutMenu } from "./PaneLayoutMenu";

const HOVER_MS = 450;

export function PaneHeader({ title, icon, lead, actions, expanded, onExpand, onClose, subheader }: PaneHeaderProps) {
  const dock = useDockContext();
  const expandRef = React.useRef<HTMLButtonElement>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const returnFocus = React.useRef<Element | null>(null);
  const [menu, setMenu] = React.useState<"hover" | "key" | null>(null);
  const menuRef = React.useRef(menu);
  menuRef.current = menu;

  const cancel = () => { if (timer.current) { clearTimeout(timer.current); timer.current = undefined; } };
  React.useEffect(() => cancel, []);

  const openMenu = (how: "hover" | "key") => {
    returnFocus.current = document.activeElement;
    setMenu(how);
  };
  const closeMenu = React.useCallback((reason?: "outside" | "select" | "escape") => {
    const previous = returnFocus.current;
    // A menu that opened by hovering must not leave the keyboard somewhere else.
    if (menuRef.current === "hover" && reason === "outside" && previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    setMenu(null);
  }, []);

  const label = expanded ? "Collapse" : "Expand";
  return (
    <>
      <div className="dk-pane-head" data-pane-head>
        {lead !== undefined && lead !== null
          ? <div className="dk-pane-lead">{lead}</div>
          : <div className="dk-pane-lead"><span className="dk-pane-title">{icon && <Icon name={icon} size={14} />}<span className="dk-ellipsis">{title}</span></span></div>}
        <div className="dk-pane-actions">
          {actions}
          <button ref={expandRef} type="button" className="dk-icon-btn" data-dk="pane-expand" title={`${label} (Ctrl+Shift+\\)`} aria-label={label}
            aria-haspopup={dock ? "menu" : undefined} aria-expanded={dock ? menu !== null : undefined} aria-keyshortcuts="Control+Shift+Backslash"
            onClick={() => { cancel(); setMenu(null); onExpand(); }}
            onPointerEnter={event => { if (dock && event.pointerType === "mouse" && !menu) { cancel(); timer.current = setTimeout(() => openMenu("hover"), HOVER_MS); } }}
            onPointerLeave={cancel}
            onKeyDown={event => { if (dock && event.key === "ArrowDown") { event.preventDefault(); cancel(); openMenu("key"); } }}>
            <Icon name={expanded ? "collapse" : "expand"} size={14} />
          </button>
          <button type="button" className="dk-icon-btn" title="Close (Ctrl+\)" aria-label="Close" aria-keyshortcuts="Control+Backslash" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </div>
      </div>
      {subheader}
      {menu && dock && <PaneLayoutMenu anchor={expandRef} dock={dock} expanded={expanded} onExpand={onExpand} onClose={closeMenu} hover={menu === "hover"} />}
    </>
  );
}
