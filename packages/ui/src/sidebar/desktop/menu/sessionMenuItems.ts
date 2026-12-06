/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Menu items for the active conversation, shared by the application menu (Session) and the title "More" menu.
import type { DkMenuItem, SessionMenuModel } from "./menuTypes";

export function exportSubmenu(model: SessionMenuModel): DkMenuItem {
  return {
    kind: "submenu", label: "Export", icon: "download", disabled: !model.canAct,
    items: [
      { label: "JSON (.json)", onSelect: () => model.onExport("json") },
      { label: "Markdown (.md)", onSelect: () => model.onExport("markdown") },
    ],
  };
}

export function workflowItems(model: SessionMenuModel): DkMenuItem[] {
  const blocked = !model.canAct, busy = blocked || model.running;
  return [
    ...(model.onNewWorktree ? [{ label: "New worktree chat", icon: "gitBranch", onSelect: model.onNewWorktree } as DkMenuItem] : []),
    ...(model.onReview ? [{ label: "Review code", icon: "code", disabled: busy, onSelect: model.onReview } as DkMenuItem] : []),
    ...(model.onGoal ? [{ label: "Start a goal", icon: "list", disabled: busy, onSelect: model.onGoal } as DkMenuItem] : []),
    ...(model.onSteer ? [{ label: "Update active task", icon: "edit", disabled: blocked || !model.running, onSelect: model.onSteer } as DkMenuItem] : []),
  ];
}

/** The Session submenu of the application menu. */
export function sessionItems(model: SessionMenuModel): DkMenuItem[] {
  const blocked = !model.canAct, busy = blocked || model.running;
  const workflows = workflowItems(model);
  return [
    ...(model.onRename ? [{ label: "Rename", icon: "edit", disabled: blocked, onSelect: model.onRename } as DkMenuItem] : []),
    { label: model.pinned ? "Unpin" : "Pin", icon: "pin", disabled: blocked, onSelect: model.onPin },
    { label: "Fork", icon: "fork", disabled: busy, onSelect: model.onFork },
    exportSubmenu(model),
    ...(workflows.length ? [{ kind: "submenu", label: "Workflows", items: workflows } as DkMenuItem] : []),
    { label: "Archive", icon: "archive", disabled: busy, onSelect: model.onArchive },
    { kind: "separator" },
    { kind: "submenu", label: "Delete", icon: "trash", disabled: busy, items: [{ label: "Confirm delete", icon: "trash", danger: true, onSelect: model.onDelete }] },
  ];
}

/** The title-row "More" menu: workflows and conversation actions grouped instead of ten flat rows. */
export function moreItems(model: SessionMenuModel): DkMenuItem[] {
  const busy = !model.canAct || model.running;
  const workflows = workflowItems(model).filter(item => !("label" in item) || item.label !== "New worktree chat");
  return [
    ...(workflows.length ? [{ kind: "submenu", label: "Workflows", icon: "code", items: workflows } as DkMenuItem] : []),
    { kind: "submenu", label: "Conversation", icon: "history", items: [
      { label: "Fork conversation", icon: "fork", disabled: busy, onSelect: model.onFork },
      { label: "Archive conversation", icon: "archive", disabled: busy, onSelect: model.onArchive },
      exportSubmenu(model),
      ...(model.onToggleOutputEdits ? [{ kind: "check", label: "Allow editing model output", checked: !!model.allowOutputEdits, disabled: !model.canAct, onSelect: model.onToggleOutputEdits } as DkMenuItem] : []),
    ] },
    ...(model.onNewWorktree ? [{ label: "New worktree chat", icon: "gitBranch", onSelect: model.onNewWorktree } as DkMenuItem] : []),
    ...(model.onOpenBrowser ? [{ label: "Open Browser Tab", icon: "globe", onSelect: model.onOpenBrowser } as DkMenuItem] : []),
  ];
}
