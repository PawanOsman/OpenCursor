/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Header row of a folder group in the sessions sidebar: collapse toggle, name, count, running dot,
// hover "new chat in this folder" button and the folder menu.
import * as React from "react";
import { Icon } from "../../../shared/icons";
import { DkMenu, type DkMenuItem } from "../Menu";
import type { ThreadGroup } from "./sidebarModel";
import type { ReorderHandleProps } from "./useReorder";

export interface FolderHeaderProps {
  group: ThreadGroup;
  closed: boolean;
  onToggle(): void;
  onNewChat(): void;
  onAction(action: "open" | "locate"): void;
  /** Drag handle props (the header is what the user grabs). Absent: the group cannot be reordered. */
  dragProps?: ReorderHandleProps;
  /** Move up / down among the folder groups (the keyboard alternative to dragging). */
  onMove?(delta: -1 | 1): void;
  canUp?: boolean;
  canDown?: boolean;
  /** Back to the automatic folder order (offered once a manual order exists). */
  onResetOrder?(): void;
}

export function FolderHeader({ group, closed, onToggle, onNewChat, onAction, dragProps, onMove, canUp, canDown, onResetOrder }: FolderHeaderProps) {
  const [menu, setMenu] = React.useState(false);
  const more = React.useRef<HTMLButtonElement>(null);
  const info = group.folder;
  if (!info) return null;
  const none = info.kind === "none";
  const tooltip = [info.path ?? (none ? "Chats with no folder" : "Folder location unknown"), info.missing ? (info.kind === "unknown" ? "Folder not recovered" : "Folder not found") : ""].filter(Boolean).join("\n");
  const items: DkMenuItem[] = [
    { label: `New chat in ${group.label}`, icon: "plus", disabled: info.missing, onSelect: onNewChat },
    ...(!none && !info.current ? [{ label: "Open folder", icon: "folderOpen", disabled: info.missing, onSelect: () => onAction("open") } as DkMenuItem] : []),
    { kind: "separator" },
    { label: closed ? "Expand" : "Collapse", icon: closed ? "expand" : "collapse", onSelect: onToggle },
    ...(onMove ? [
      { label: "Move up", icon: "arrowUp", disabled: !canUp, onSelect: () => onMove(-1) } as DkMenuItem,
      { label: "Move down", icon: "arrowDown", disabled: !canDown, onSelect: () => onMove(1) } as DkMenuItem,
    ] : []),
    ...(onResetOrder ? [{ label: "Reset folder order", icon: "reset", onSelect: onResetOrder } as DkMenuItem] : []),
  ];
  return (
    <div className={"dk-group-head dk-folder-head" + (info.current ? " current" : "") + (info.missing ? " missing" : "") + (menu ? " menu-open" : "")}
      onContextMenu={event => { event.preventDefault(); setMenu(true); }} {...dragProps}>
      <button className="dk-group-label dk-folder-label" aria-expanded={!closed} aria-current={info.current ? "true" : undefined} title={tooltip} onClick={onToggle}>
        <Icon name={closed ? "chevR" : "chevD"} size={11} />
        <Icon name={closed || info.missing ? "folder" : "folderOpen"} size={13} />
        <span className="dk-folder-title">{group.label}</span>
        {info.running && <span className="dk-folder-dot" role="img" aria-label="Sessions running" />}
        <span className="dk-group-count">{group.total}</span>
      </button>
      <button className="dk-icon-btn dk-folder-add" aria-label={`New chat in ${group.label}`} title={`New chat in ${group.label}`} disabled={info.missing} onClick={onNewChat}>
        <Icon name="plus" size={13} />
      </button>
      <button ref={more} className="dk-icon-btn dk-folder-more" aria-label={`Actions for ${group.label}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(value => !value)}>
        <Icon name="more" size={14} />
      </button>
      {menu && <DkMenu anchor={more} items={items} align="end" label="Folder actions" onClose={() => setMenu(false)} />}
    </div>
  );
}
