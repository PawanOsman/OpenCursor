/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// ONE menu surface: the rows of a single level (root, flyout or drill view). The stack logic lives in
// useMenuStack; this component only renders roles/aria and forwards pointer and key events.
import * as React from "react";
import { Icon } from "../../../shared/icons";
import type { DkMenuItem } from "./menuTypes";

export interface MenuLevelProps {
  items: DkMenuItem[];
  depth: number;
  baseId: string;
  surfaceRef(el: HTMLDivElement | null): void;
  label?: string;
  /** Row id that opened this level (aria-labelledby). */
  labelledBy?: string;
  style?: React.CSSProperties;
  active: number;
  /** Index of the row whose submenu is open (flyout mode). */
  openIndex?: number;
  /** Drill mode: item 0 of a deeper level is the "back" header. */
  drillBack?: boolean;
  onKeyDown(event: React.KeyboardEvent): void;
  onSurfaceEnter?(): void;
  onSurfaceMove?(event: React.MouseEvent): void;
  onRowHover(index: number, item: DkMenuItem): void;
  onRowMove?(index: number, event: React.MouseEvent): void;
  onRowClick(index: number, item: DkMenuItem): void;
}

export const surfaceId = (baseId: string, depth: number) => `${baseId}-m${depth}`;
export const rowId = (baseId: string, depth: number, index: number) => `${baseId}-${depth}-${index}`;

export function MenuLevel({ items, depth, baseId, surfaceRef, label, labelledBy, style, active, openIndex, drillBack, onKeyDown, onSurfaceEnter, onSurfaceMove, onRowHover, onRowMove, onRowClick }: MenuLevelProps) {
  const hasMarks = items.some(item => item.kind === "check" || item.kind === "radio" || ("icon" in item && !!item.icon));
  const nested = depth > 0 && !drillBack;
  return (
    <div ref={surfaceRef} id={surfaceId(baseId, depth)} className={"more-menu dk-menu" + (nested ? " dk-submenu" : "") + (drillBack ? " dk-drill" : "")} role="menu"
      aria-label={labelledBy ? undefined : label} aria-labelledby={labelledBy} tabIndex={-1} onKeyDown={onKeyDown} onMouseEnter={onSurfaceEnter} onMouseMove={onSurfaceMove}
      aria-activedescendant={active >= 0 ? rowId(baseId, depth, active) : undefined} data-level={depth || undefined} style={style}>
      {items.map((item, index) => {
        if (item.kind === "separator") return <div key={index} className="dk-menu-sep" role="separator" />;
        if (item.kind === "label") return <div key={index} className="dk-menu-label" role="presentation">{item.text}</div>;
        const sub = item.kind === "submenu";
        const back = !!drillBack && index === 0;
        const role = item.kind === "check" ? "menuitemcheckbox" : item.kind === "radio" ? "menuitemradio" : "menuitem";
        const checked = item.kind === "check" || item.kind === "radio" ? item.checked : undefined;
        const open = sub && openIndex === index;
        return (
          <button key={index} id={rowId(baseId, depth, index)} type="button" role={role} aria-checked={checked} aria-disabled={item.disabled || undefined} title={"title" in item ? item.title : undefined} data-active={index === active || undefined}
            aria-haspopup={sub ? "menu" : undefined} aria-expanded={sub ? !!open : undefined} aria-controls={open ? surfaceId(baseId, depth + 1) : undefined}
            data-open={open || undefined} data-back={back || undefined} data-index={index}
            className={"dk-menu-item" + ("danger" in item && item.danger ? " danger" : "") + (sub ? " dk-menu-sub" : "")}
            // Keep focus on the surface so arrow keys keep working after a click.
            onMouseDown={event => event.preventDefault()}
            onMouseEnter={() => onRowHover(index, item)} onMouseMove={onRowMove ? event => onRowMove(index, event) : undefined} onClick={() => onRowClick(index, item)}>
            {item.kind === "check" || item.kind === "radio"
              ? <span className="dk-menu-mark">{item.checked && <Icon name="check" size={13} />}</span>
              : "icon" in item && item.icon ? <Icon name={item.icon} size={13} /> : hasMarks ? <span className="dk-menu-mark" aria-hidden="true" /> : null}
            <span className="dk-menu-text">{item.label}</span>
            {"hint" in item && item.hint && <span className="dk-menu-hint">{item.hint}</span>}
            {"shortcut" in item && item.shortcut && <kbd className="dk-menu-shortcut">{item.shortcut}</kbd>}
            {sub && <span className="dk-menu-chev" aria-hidden="true"><Icon name="chevR" size={12} /></span>}
          </button>
        );
      })}
    </div>
  );
}
