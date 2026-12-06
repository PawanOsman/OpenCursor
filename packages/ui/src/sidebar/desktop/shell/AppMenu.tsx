/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The application menu behind the hamburger button: File / Edit / View / Session / Window / Help as real submenus.
import * as React from "react";
import { getDesktopApi, type RecentFolder } from "../../../shared/desktopApi";
import { DkMenu, type DkMenuItem } from "../Menu";
import { targetPane } from "../dock/useDockController";
import type { GroupByModel, SessionMenuModel } from "../menu/menuTypes";
import { sessionItems } from "../menu/sessionMenuItems";
import type { DockController, PaneId } from "../types";
import { DOCK_POSITIONS, PANE_META, TOGGLE_ORDER } from "./paneMeta";
import { openExternal, REPO_URL } from "./shellUtils";

export interface AppMenuProps {
  anchor: React.RefObject<HTMLElement | null>;
  controller: DockController;
  sidebarOpen: boolean;
  /** Element that had focus before the menu opened; Edit commands act on it. */
  restoreFocus(): void;
  onNew(): void;
  onOpenFolder(): void;
  onRecentFolder(path: string): void;
  onCloseFolder?(): void;
  onSettings(): void;
  onToggleSidebar(): void;
  onClose(): void;
  /** Starts a chat in a folder (a path), or without one (null). */
  onNewInFolder?(path: string | null): void;
  sessionMenu?: SessionMenuModel;
  groupBy?: GroupByModel;
}

const GROUP_LABELS: [string, string][] = [["folder", "Folder"], ["date", "Date"], ["status", "Status"], ["none", "None"]];
const sub = (label: string, items: DkMenuItem[], extra: Partial<Extract<DkMenuItem, { kind: "submenu" }>> = {}): DkMenuItem => ({ kind: "submenu", label, items, ...extra });

export function AppMenu({ anchor, controller, sidebarOpen, restoreFocus, onNew, onOpenFolder, onRecentFolder, onCloseFolder, onSettings, onToggleSidebar, onClose, onNewInFolder, sessionMenu, groupBy }: AppMenuProps) {
  const [recent, setRecent] = React.useState<RecentFolder[]>([]);
  React.useEffect(() => {
    let live = true;
    void getDesktopApi()?.folders.recent().then(list => { if (live) setRecent(list); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const api = getDesktopApi();
  const edit = (action: "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll") => () => {
    restoreFocus();
    void api?.system.edit(action).catch(() => {});
  };
  const existing = recent.filter(folder => folder.exists);
  const zoom: DkMenuItem[] = [
    { label: "Zoom in", shortcut: "Ctrl+=", disabled: !api, keepOpen: true, onSelect: () => { void api?.system.setZoom("in").catch(() => {}); } },
    { label: "Zoom out", shortcut: "Ctrl+-", disabled: !api, keepOpen: true, onSelect: () => { void api?.system.setZoom("out").catch(() => {}); } },
    { label: "Actual size", shortcut: "Ctrl+0", disabled: !api, onSelect: () => { void api?.system.setZoom("reset").catch(() => {}); } },
  ];
  const fullScreen: DkMenuItem = { label: "Full screen", shortcut: "F11", disabled: !api, onSelect: () => { void api?.system.toggleFullScreen().catch(() => {}); } };
  const { state } = controller;
  const target = targetPane(state.open);
  const layout: DkMenuItem[] = [
    { label: "Reset pane layout", icon: "reset", disabled: state.open.length === 0, onSelect: () => controller.resetLayout() },
    state.expanded
      ? { label: "Collapse pane", icon: "collapse", onSelect: () => controller.setExpanded(null) }
      : { label: "Expand pane", icon: "expand", disabled: !target, onSelect: () => target && controller.setExpanded(target) },
  ];

  const file: DkMenuItem[] = [
    { label: "New chat", icon: "plus", shortcut: "Ctrl+Shift+O", onSelect: onNew },
    ...(onNewInFolder ? [sub("New chat in folder", [
      ...existing.slice(0, 8).map((folder): DkMenuItem => ({ label: folder.name, icon: "folder", title: folder.path, onSelect: () => onNewInFolder(folder.path) })),
      ...(existing.length ? [{ kind: "separator" } as DkMenuItem] : []),
      { label: "No folder", icon: "folder", onSelect: () => onNewInFolder(null) },
      { label: "Open folder…", icon: "folderOpen", onSelect: onOpenFolder },
    ], { icon: "plus" })] : []),
    { label: "Open folder…", icon: "folderOpen", shortcut: "Ctrl+O", onSelect: onOpenFolder },
    sub("Recent folders", existing.length
      ? existing.slice(0, 10).map((folder): DkMenuItem => ({ label: folder.name, icon: "folder", title: folder.path, onSelect: () => onRecentFolder(folder.path) }))
      : [{ label: "No recent folders", disabled: true, onSelect() {} }], { icon: "folder" }),
    ...(onCloseFolder ? [{ kind: "separator" } as DkMenuItem, { label: "Close folder", icon: "folder", onSelect: onCloseFolder } as DkMenuItem] : []),
  ];
  const editItems: DkMenuItem[] = [
    { label: "Undo", shortcut: "Ctrl+Z", disabled: !api, onSelect: edit("undo") },
    { label: "Redo", shortcut: "Ctrl+Y", disabled: !api, onSelect: edit("redo") },
    { kind: "separator" },
    { label: "Cut", shortcut: "Ctrl+X", disabled: !api, onSelect: edit("cut") },
    { label: "Copy", shortcut: "Ctrl+C", disabled: !api, onSelect: edit("copy") },
    { label: "Paste", shortcut: "Ctrl+V", disabled: !api, onSelect: edit("paste") },
    { label: "Select all", shortcut: "Ctrl+A", disabled: !api, onSelect: edit("selectAll") },
  ];
  const view: DkMenuItem[] = [
    { kind: "check", label: "Sidebar", checked: sidebarOpen, shortcut: "Ctrl+B", onSelect: onToggleSidebar },
    sub("Panes", [...TOGGLE_ORDER, "tasks" as PaneId].map((id): DkMenuItem => ({ kind: "check", label: PANE_META[id].label, checked: controller.isOpen(id), shortcut: PANE_META[id].shortcut, onSelect: () => controller.toggle(id) }))),
    sub("Dock position", DOCK_POSITIONS.map(({ id, label }): DkMenuItem => ({ kind: "radio", label, checked: state.position === id, onSelect: () => controller.setPosition(id) }))),
    sub("Layout", layout),
    sub("Zoom", zoom),
    ...(groupBy ? [sub("Group by", GROUP_LABELS.filter(([id]) => id !== "folder" || groupBy.folders).map(([id, label]): DkMenuItem => ({ kind: "radio", label, checked: groupBy.value === id, onSelect: () => groupBy.set(id) })),
      { hint: GROUP_LABELS.find(([id]) => id === groupBy.value)?.[1] })] : []),
    { kind: "separator" },
    fullScreen,
  ];
  const session = sessionMenu && sessionItems(sessionMenu);
  const win = (action: "minimize" | "maximize" | "close") => () => { void api?.system.windowAction(action).catch(() => {}); };
  const windowItems: DkMenuItem[] = [
    { label: "Minimize", icon: "collapse", disabled: !api, onSelect: win("minimize") },
    { label: "Maximize / Restore", icon: "expand", disabled: !api, onSelect: win("maximize") },
    fullScreen,
    sub("Zoom", zoom),
    { kind: "separator" },
    { kind: "check", label: "Sidebar", checked: sidebarOpen, shortcut: "Ctrl+B", onSelect: onToggleSidebar },
    { label: "Reset pane layout", icon: "reset", disabled: state.open.length === 0, onSelect: () => controller.resetLayout() },
    { kind: "separator" },
    { label: "Quit OpenCursor", icon: "close", shortcut: "Alt+F4", disabled: !api, onSelect: win("close") },
  ];
  const help: DkMenuItem[] = [
    { label: "Documentation", icon: "externalLink", onSelect: () => openExternal(REPO_URL) },
    { label: "Report an issue", icon: "externalLink", onSelect: () => openExternal(`${REPO_URL}/issues`) },
  ];
  const items: DkMenuItem[] = [
    sub("File", file),
    sub("Edit", editItems),
    sub("View", view),
    ...(session ? [sub("Session", session)] : []),
    sub("Window", windowItems),
    sub("Help", help),
    { kind: "separator" },
    { label: "Settings…", icon: "settings", shortcut: "Ctrl+,", onSelect: onSettings },
  ];
  return <DkMenu anchor={anchor} items={items} label="Application menu" minWidth={220} onClose={onClose} />;
}
