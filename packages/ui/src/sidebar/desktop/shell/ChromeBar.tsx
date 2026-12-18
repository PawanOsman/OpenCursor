/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The 46px window chrome: menu, sidebar toggle, back/forward and the session title row.
// The bar is the drag area; the OS draws the caption buttons over its right edge.
import * as React from "react";
import { Icon } from "../../../shared/icons";
import type { GroupByModel, SessionMenuModel } from "../menu/menuTypes";
import type { DockController } from "../types";
import { AppMenu } from "./AppMenu";
import type { NavHistory } from "./useNavHistory";

export interface ChromeBarProps {
  controller: DockController;
  sidebarOpen: boolean;
  nav: NavHistory;
  onToggleSidebar(): void;
  onNew(): void;
  onOpenFolder(): void;
  onRecentFolder(path: string): void;
  /** Offered only while a folder is open. */
  onCloseFolder?(): void;
  onSettings(): void;
  /** Application menu extras (all optional): New chat in folder, Session submenu, Group by. */
  onNewInFolder?(path: string | null): void;
  sessionMenu?: SessionMenuModel;
  groupBy?: GroupByModel;
  children?: React.ReactNode;
  /** Lead buttons shown in this bar (false when they live in the full-height sidebar header). */
  showLead?: boolean;
}

function ChromeLeadView({ controller, sidebarOpen, nav, onToggleSidebar, onNew, onOpenFolder, onRecentFolder, onCloseFolder, onSettings, onNewInFolder, sessionMenu, groupBy }: Omit<ChromeBarProps, "children" | "showLead">) {
  const [menu, setMenu] = React.useState(false);
  const menuButton = React.useRef<HTMLButtonElement>(null);
  const lastFocus = React.useRef<HTMLElement | null>(null);
  return (
    <>
      <div className="dk-chrome-lead">
        <button ref={menuButton} className="dk-icon-btn" data-dk="menu" aria-label="Application menu" aria-haspopup="menu" aria-expanded={menu} title="Menu"
          onMouseDown={event => { lastFocus.current = document.activeElement as HTMLElement | null; event.preventDefault(); }}
          onClick={() => { if (!menu && !lastFocus.current) lastFocus.current = menuButton.current; setMenu(value => !value); }}>
          <Icon name="menu" size={16} />
        </button>
        <button className="dk-icon-btn" data-dk="sidebar-toggle" aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"} aria-pressed={sidebarOpen}
          aria-keyshortcuts="Control+B" title={`${sidebarOpen ? "Hide" : "Show"} sidebar (Ctrl+B)`} onClick={onToggleSidebar}>
          <Icon name="sidebar" size={16} />
        </button>
        <button className="dk-icon-btn" data-dk="back" aria-label="Back" title="Back (Alt+Left)" disabled={!nav.canBack} onClick={nav.back}>
          <Icon name="chevL" size={16} />
        </button>
        <button className="dk-icon-btn" data-dk="forward" aria-label="Forward" title="Forward (Alt+Right)" disabled={!nav.canForward} onClick={nav.forward}>
          <Icon name="chevR" size={16} />
        </button>
      </div>
      {menu && <AppMenu anchor={menuButton} controller={controller} sidebarOpen={sidebarOpen}
        restoreFocus={() => { const el = lastFocus.current; if (el && document.contains(el)) el.focus(); }}
        onNew={onNew} onOpenFolder={onOpenFolder} onRecentFolder={onRecentFolder} onCloseFolder={onCloseFolder} onSettings={onSettings} onToggleSidebar={onToggleSidebar}
        onNewInFolder={onNewInFolder} sessionMenu={sessionMenu} groupBy={groupBy}
        onClose={() => { lastFocus.current = null; setMenu(false); }} />}
    </>
  );
}

// Memoised: the window frame renders on every streamed frame of the chat, and this part does not depend on the transcript.
export const ChromeLead = React.memo(ChromeLeadView);

export function ChromeBar({ showLead = true, children, ...lead }: ChromeBarProps) {
  return (
    <header className="dk-chrome">
      {showLead && <ChromeLead {...lead} />}
      <div className="dk-titlebar">{children}</div>
    </header>
  );
}
