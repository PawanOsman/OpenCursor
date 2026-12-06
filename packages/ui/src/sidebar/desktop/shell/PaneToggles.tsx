/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pane buttons at the right end of the title row, plus the "view options" menu.
import * as React from "react";
import { Icon } from "../../../shared/icons";
import { DkMenu, type DkMenuItem } from "../Menu";
import { targetPane } from "../dock/useDockController";
import type { DockController, PaneId } from "../types";
import { ariaShortcut, DOCK_POSITIONS, PANE_META, TOGGLE_ORDER } from "./paneMeta";
import { usePhoneSheetContext } from "../phone";

export function dockMenuItems(controller: DockController): DkMenuItem[] {
  const { state } = controller;
  const target = targetPane(state.open);
  return [
    { kind: "check", label: PANE_META.tasks.label, checked: controller.isOpen("tasks"), onSelect: () => controller.toggle("tasks") },
    { kind: "separator" },
    { kind: "submenu", label: "Dock position", hint: DOCK_POSITIONS.find(({ id }) => id === state.position)?.label, items: DOCK_POSITIONS.map(({ id, label }): DkMenuItem => ({ kind: "radio", label, checked: state.position === id, onSelect: () => controller.setPosition(id) })) },
    { kind: "separator" },
    { label: "Reset pane layout", icon: "reset", disabled: state.open.length === 0, onSelect: () => controller.resetLayout() },
    state.expanded
      ? { label: "Collapse pane", icon: "collapse", onSelect: () => controller.setExpanded(null) }
      : { label: "Expand pane", icon: "expand", disabled: !target, onSelect: () => target && controller.setExpanded(target) },
  ];
}

/** The count is part of the button's own label; the visible badge is decoration. */
function Badge({ count }: { count: number }) {
  if (count <= 0) return null;
  return <span className="dk-badge" aria-hidden="true">{count > 99 ? "99+" : count}</span>;
}

/** Phone: one button whose menu switches the workbench between the chat and one pane (see phone.ts). */
function PhonePanes({ controller, changeCount, runningCount }: { controller: DockController; changeCount: number; runningCount: number }) {
  const sheet = usePhoneSheetContext()!;
  const [menu, setMenu] = React.useState(false);
  const button = React.useRef<HTMLButtonElement>(null);
  const counts: Partial<Record<PaneId, number>> = { changes: changeCount, tasks: runningCount };
  const shown = sheet.sheet;
  const total = changeCount + runningCount;
  const items: DkMenuItem[] = [
    { kind: "radio", label: "Chat", checked: shown === null, onSelect: sheet.showChat },
    { kind: "separator" },
    ...(["tasks", ...TOGGLE_ORDER] as PaneId[]).map((id): DkMenuItem => {
      const count = counts[id] ?? 0;
      return { kind: "radio", label: count > 0 ? `${PANE_META[id].label} (${count})` : PANE_META[id].label, checked: shown === id, onSelect: () => sheet.showPane(id) };
    }),
    ...(shown ? [{ kind: "separator" } as DkMenuItem, { label: `Close ${PANE_META[shown].label}`, icon: "close", onSelect: () => controller.close(shown) } as DkMenuItem] : []),
  ];
  return (
    <div className="dk-toggles dk-toggles-phone" role="toolbar" aria-label="Panes">
      <button ref={button} className="dk-icon-btn dk-toggle" data-dk="phone-panes" aria-haspopup="menu" aria-expanded={menu} aria-pressed={shown !== null}
        aria-label={shown ? `Panes: ${PANE_META[shown].label} shown` : total > 0 ? `Panes, ${total} active` : "Panes"} title="Panes" onClick={() => setMenu(value => !value)}>
        <Icon name={shown ? PANE_META[shown].icon : "panelSplit"} size={16} /><Badge count={shown ? 0 : total} />
      </button>
      {menu && <DkMenu anchor={button} align="end" label="Panes" items={items} onClose={() => setMenu(false)} />}
    </div>
  );
}

export function PaneToggles(props: { controller: DockController; changeCount: number; runningCount: number }) {
  const sheet = usePhoneSheetContext();
  return sheet?.phone ? <PhonePanes {...props} /> : <DesktopPaneToggles {...props} />;
}

function DesktopPaneToggles({ controller, changeCount, runningCount }: { controller: DockController; changeCount: number; runningCount: number }) {
  const [menu, setMenu] = React.useState(false);
  const menuButton = React.useRef<HTMLButtonElement>(null);
  const toggle = (id: PaneId) => {
    const meta = PANE_META[id];
    const open = controller.isOpen(id);
    const count = id === "changes" ? changeCount : id === "tasks" ? runningCount : 0;
    const noun = id === "changes" ? "pending" : "running";
    const badge = <Badge count={count} />;
    return (
      <button key={id} className="dk-icon-btn dk-toggle" data-dk-toggle={id} aria-pressed={open} aria-label={count > 0 ? `${meta.label}, ${count} ${noun}` : meta.label}
        aria-keyshortcuts={ariaShortcut(meta.shortcut)} title={meta.shortcut ? `${meta.label} (${meta.shortcut})` : meta.label}
        onClick={() => controller.toggle(id)}>
        <Icon name={meta.icon} size={15} />{badge}
      </button>
    );
  };
  return (
    <div className="dk-toggles" role="toolbar" aria-label="Panes">
      {toggle("tasks")}
      <span className="dk-sep" aria-hidden="true" />
      {TOGGLE_ORDER.map(toggle)}
      <button ref={menuButton} className="dk-icon-btn" data-dk="view-options" aria-label="View options" aria-haspopup="menu" aria-expanded={menu} title="View options"
        onClick={() => setMenu(value => !value)}>
        <Icon name="panelSplit" size={15} />
      </button>
      {menu && <DkMenu anchor={menuButton} align="end" label="View options" items={dockMenuItems(controller)} onClose={() => setMenu(false)} />}
    </div>
  );
}
