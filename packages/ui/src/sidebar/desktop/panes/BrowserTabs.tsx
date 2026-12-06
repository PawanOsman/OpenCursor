/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The tab strip shared by the terminal and browser panes (header `lead`).
import * as React from "react";
import { Icon } from "../../../shared/icons";

export interface StripTab {
  id: string;
  label: string;
  /** Longer hover text (full URL, cwd...). */
  title?: string;
  /** Leading glyph (favicon, shell icon). */
  icon?: React.ReactNode;
  /** Shows the small spinner instead of the icon. */
  busy?: boolean;
  /** Dimmed (exited process). */
  dim?: boolean;
}

export interface TabStripProps {
  tabs: StripTab[];
  active: string | null;
  label: string;
  onSelect(id: string): void;
  onClose(id: string): void;
  onAdd?(): void;
  addLabel?: string;
}

export function TabStrip({ tabs, active, label, onSelect, onClose, onAdd, addLabel = "New tab" }: TabStripProps) {
  const refs = React.useRef(new Map<string, HTMLDivElement>());
  const focusTab = (id: string | undefined) => { if (id) { onSelect(id); refs.current.get(id)?.focus(); } };

  const onKeyDown = (event: React.KeyboardEvent, index: number, id: string) => {
    if (event.key === "ArrowRight") { event.preventDefault(); focusTab(tabs[(index + 1) % tabs.length]?.id); }
    else if (event.key === "ArrowLeft") { event.preventDefault(); focusTab(tabs[(index - 1 + tabs.length) % tabs.length]?.id); }
    else if (event.key === "Home") { event.preventDefault(); focusTab(tabs[0]?.id); }
    else if (event.key === "End") { event.preventDefault(); focusTab(tabs[tabs.length - 1]?.id); }
    else if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(id); }
    else if (event.key === "Delete") { event.preventDefault(); onClose(id); }
  };

  return (
    <div className="dk-tabs" role="tablist" aria-label={label}>
      {tabs.map((tab, index) => {
        const selected = tab.id === active;
        return (
          <div
            key={tab.id}
            ref={el => { if (el) refs.current.set(tab.id, el); else refs.current.delete(tab.id); }}
            className={"dk-tab" + (selected ? " active" : "") + (tab.dim ? " dim" : "")}
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            title={tab.title ?? tab.label}
            onClick={() => onSelect(tab.id)}
            onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
            onAuxClick={event => { if (event.button === 1) { event.preventDefault(); onClose(tab.id); } }}
            onKeyDown={event => onKeyDown(event, index, tab.id)}
          >
            {tab.busy ? <span className="status-spinner dk-tab-spin" aria-hidden="true" /> : tab.icon ? <span className="dk-tab-icon" aria-hidden="true">{tab.icon}</span> : null}
            <span className="dk-tab-title">{tab.label}</span>
            <button type="button" className="dk-tab-close" tabIndex={-1} aria-label={`Close ${tab.label}`} title="Close"
              onClick={event => { event.stopPropagation(); onClose(tab.id); }}>
              <Icon name="close" size={11} />
            </button>
          </div>
        );
      })}
      {onAdd && (
        <button type="button" className="dk-icon-btn dk-tab-add" aria-label={addLabel} title={addLabel} onClick={onAdd}>
          <Icon name="plus" size={14} />
        </button>
      )}
    </div>
  );
}
