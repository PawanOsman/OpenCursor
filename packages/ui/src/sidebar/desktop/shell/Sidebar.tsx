/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Sessions sidebar: New / Search / Customize, grouped conversation list, settings.
import * as React from "react";
import type { SessionFolder } from "@opencursor/core/shared/sessionFolders";
import { Icon } from "../../../shared/icons";
import type { ConversationSummary } from "../../types";
import { DkMenu, type DkMenuItem } from "../Menu";
import { acquireOverlay } from "../overlay";
import { ConfirmDialog } from "./ConfirmDialog";
import { FolderHeader } from "./FolderHeader";
import { RenameInput } from "./RenameInput";
import type { ThreadAttention } from "../types";
import { useReorder, type Reorder } from "./useReorder";
import {
  ancestorIds, buildGroups, canReorderGroups, canReorderPinned, clampSidebarWidth, descendantIds, effectiveGroupBy, flattenRows, folderLabels, formatAge, groupOrderAfterMove, pinnedOrderAfterMove, reorderableGroupKeys, rememberFolderOrder, SIDEBAR_DEFAULT, toggleCollapsed, toggleFork,
  type ForkMode, type GroupBy, type SidebarPrefs, type SortBy, type TreeRow,
} from "./sidebarModel";

/** Rows shown per folder before "Show N more". */
export const FOLDER_ROWS = 8;
/** Rows a date group (Recents) draws before "Show more": drawing every session of every folder at once froze the window while the list filled in. */
export const RECENT_ROWS = 30;

export interface SidebarProps {
  conversations: ConversationSummary[];
  activeId: string | undefined;
  runningIds: ReadonlySet<string>;
  attention?: ReadonlyMap<string, ThreadAttention>;
  prefs: SidebarPrefs;
  setPrefs(update: (previous: SidebarPrefs) => SidebarPrefs): void;
  onNew(): void;
  onSearch(): void;
  onCustomize(): void;
  onSettings(): void;
  onSelect(id: string): void;
  onFork(id: string): void;
  /** Pin or unpin: stored with the session, so it follows it across folders, windows and restarts. */
  onPin(id: string, pinned: boolean): void;
  onArchive(id: string): void;
  onDelete(id: string): void;
  onExport(id: string, format?: "json" | "markdown"): void;
  /** Folder table from the host (desktop). Absent: no folder grouping is offered. */
  folders?: readonly SessionFolder[];
  currentFolderId?: string;
  /** A live folder switch is in progress. */
  switching?: boolean;
  onNewInFolder?(folderId: string): void;
  onFolderAction?(folderId: string, action: "open" | "locate"): void;
  /** Rename a session (any folder). An empty title resets it to the automatic one. Absent: renaming is not offered. */
  onRename?(id: string, title: string): void;
  /** The user's manual order of the folder groups (group keys `folder:<id>`), persisted by the host. */
  groupOrder?: readonly string[];
  /** The complete visible order of the pinned sessions after a move. Absent: pinned chats cannot be reordered. */
  onReorderPinned?(ids: string[]): void;
  /** The complete order of the folder groups after a move ([] resets to the automatic order). Absent: groups cannot be reordered. */
  onSetGroupOrder?(order: string[]): void;
}

/** What a pinned row needs to take part in drag-and-drop reordering. Stable object; the primitives on the row say what changed. */
interface PinDnd {
  handle(id: string): ReturnType<Reorder["handleProps"]>;
  target(id: string): ReturnType<Reorder["targetProps"]>;
  move(id: string, delta: -1 | 1): void;
}

export const REORDER_HINT_ID = "dk-reorder-hint";

function useNow(intervalMs: number): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

interface RowProps {
  conversation: ConversationSummary;
  active: boolean;
  running: boolean;
  /** Waiting for the user, or finished/failed unseen; undefined = nothing to flag. */
  attention?: ThreadAttention;
  pinned: boolean;
  showTime: boolean;
  /** Fork tree: 0 = top level. */
  depth: number;
  /** Direct forks below this row, and whether they are hidden. */
  kids: number;
  closed: boolean;
  /** Last among its siblings: ends the tree connector. */
  last: boolean;
  /** The open session is one of the hidden forks. */
  containsActive: boolean;
  /** Muted folder name shown before the age (non-folder groupings with more than one folder). */
  folderChip?: string;
  /** This row was just clicked and its folder is being switched to. */
  busy?: boolean;
  now: number;
  /** Pinned top-level row of a list that can be reordered. */
  reorderable?: boolean;
  dragging?: boolean;
  /** "dk-drop-before" / "dk-drop-after" while a drag hovers this row. */
  dropClass?: string;
  /** Slide (px) while a drag makes room, and whether the row belongs to the pinned list (animated reorder). */
  shift?: number;
  flip?: boolean;
  canUp?: boolean;
  canDown?: boolean;
  pinDnd?: PinDnd;
  /** The row title is being edited (opened from elsewhere, e.g. F2 handled by the list). */
  onRename?(id: string, title: string): void;
  // Stable and keyed by conversation, so a row only re-renders when its own data changes (not on every streamed chunk).
  onSelect(id: string): void;
  onPin(id: string, pinned: boolean): void;
  onToggleFork(id: string): void;
  onFork(id: string): void;
  onExport(id: string, format?: "json" | "markdown"): void;
  onArchive(id: string): void;
  onDelete(conversation: ConversationSummary): void;
}

const ThreadRow = React.memo(function ThreadRow({ conversation, active, running, attention, pinned, showTime, depth, kids, closed, last, containsActive, folderChip, busy, now, reorderable, dragging, dropClass, shift, flip, canUp, canDown, pinDnd, onRename, onSelect, onPin, onToggleFork, onFork, onExport, onArchive, onDelete }: RowProps) {
  const [menu, setMenu] = React.useState(false);
  const [editing, setEditing] = React.useState(false);
  // The typed title is shown at once; the host's list replaces it a moment later.
  const [typed, setTyped] = React.useState<string>();
  React.useEffect(() => { setTyped(undefined); }, [conversation.title]);
  const title = typed ?? conversation.title;
  const more = React.useRef<HTMLButtonElement>(null);
  const id = conversation.id;
  const wrap = React.useRef<HTMLDivElement>(null);
  // A session opened from elsewhere (search, a tab, another window) is brought into view.
  React.useEffect(() => { if (active) wrap.current?.scrollIntoView?.({ block: "nearest" }); }, [active]);
  const items: DkMenuItem[] = [
    ...(onRename ? [{ label: "Rename", icon: "edit", shortcut: "F2", onSelect: () => setEditing(true) } as DkMenuItem] : []),
    { label: pinned ? "Unpin" : "Pin", icon: "pin", onSelect: () => onPin(id, !pinned) },
    ...(reorderable && pinDnd ? [
      { label: "Move up", icon: "arrowUp", disabled: !canUp, onSelect: () => pinDnd.move(id, -1) } as DkMenuItem,
      { label: "Move down", icon: "arrowDown", disabled: !canDown, onSelect: () => pinDnd.move(id, 1) } as DkMenuItem,
    ] : []),
    ...(kids > 0 ? [{ label: closed ? "Show forks" : "Hide forks", icon: closed ? "expand" : "collapse", onSelect: () => onToggleFork(id) } as DkMenuItem] : []),
    { label: "Fork", icon: "fork", disabled: running, onSelect: () => onFork(id) },
    { kind: "submenu", label: "Export", icon: "download", items: [
      { label: "JSON (.json)", onSelect: () => onExport(id, "json") },
      { label: "Markdown (.md)", onSelect: () => onExport(id, "markdown") },
    ] },
    { label: "Archive", icon: "archive", disabled: running, onSelect: () => onArchive(id) },
    { kind: "separator" },
    { label: "Delete", icon: "trash", danger: true, disabled: running, onSelect: () => onDelete(conversation) },
  ];
  const handle = reorderable && !editing ? pinDnd?.handle(id) : undefined;
  const target = reorderable && !editing ? pinDnd?.target(id) : undefined;
  return (
    <div ref={wrap} data-conversation-id={id} data-state={attention ?? (running ? "working" : undefined)} className={"dk-thread-wrap" + (active ? " active" : "") + (containsActive ? " has-active" : "") + (menu ? " menu-open" : "") + (depth ? " is-fork" : "") + (last ? " is-last" : "") + (dragging ? " is-dragging" : "") + (dropClass ? " " + dropClass : "") + (editing ? " is-editing" : "")}
      style={depth || shift ? { ...(depth ? { "--depth": depth } : {}), ...(shift ? { "--dk-shift": shift + "px" } : {}) } as React.CSSProperties : undefined} data-flip-kind={flip ? "pin" : undefined} data-flip-id={flip ? id : undefined} data-depth={depth || undefined} role={depth ? "group" : undefined} aria-label={depth ? `Fork, level ${depth}` : undefined} onContextMenu={event => { event.preventDefault(); setMenu(true); }}
      {...handle} {...target}
      onKeyDown={event => {
        if (editing) return;
        if (event.key === "F2" && onRename && !event.ctrlKey && !event.altKey && !event.metaKey) { event.preventDefault(); setEditing(true); return; }
        handle?.onKeyDown(event);
      }}>
      {editing ? (
        <div className="dk-thread dk-thread-editing">
          <Icon name={pinned ? "pin" : "code"} size={14} />
          <RenameInput value={title} className="dk-thread-rename"
            onCommit={next => { setEditing(false); if (next) setTyped(next); onRename?.(id, next); }}
            onCancel={() => setEditing(false)} />
        </div>
      ) : (
      <button className="dk-thread" aria-current={active ? "true" : undefined} aria-expanded={kids > 0 ? !closed : undefined} aria-busy={busy || undefined} title={title} onClick={() => onSelect(id)}
        onDoubleClick={onRename ? event => { event.preventDefault(); setEditing(true); } : undefined}>
        {attention === "input" ? <span className="dk-thread-flag" role="img" aria-label="Waiting for your answer" title="Waiting for your answer"><Icon name="chat" size={14} /></span>
          : running ? <span className="status-spinner dk-thread-spin" role="status" aria-label="Running" />
          : attention === "done" ? <span className="dk-thread-flag" role="img" aria-label="Finished, not opened yet" title="Finished, not opened yet"><Icon name="check" size={14} /></span>
          : attention === "error" ? <span className="dk-thread-flag" role="img" aria-label="Stopped with an error, not opened yet" title="Stopped with an error, not opened yet"><Icon name="close" size={14} /></span>
          : <Icon name={pinned ? "pin" : "code"} size={14} />}
        <span className="dk-thread-title">{title}</span>
        {kids > 0 && (
          <span className="dk-thread-kids" role="button" tabIndex={0} aria-expanded={!closed} aria-label={`${closed ? "Show" : "Hide"} ${kids} fork${kids === 1 ? "" : "s"}`} title={closed ? `Show ${kids} fork${kids === 1 ? "" : "s"}` : "Hide forks"}
            onClick={event => { event.stopPropagation(); onToggleFork(id); }}
            onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); onToggleFork(id); } }}>
            <Icon name={closed ? "chevR" : "chevD"} size={10} />{kids}
          </span>
        )}
        {folderChip && <span className="dk-thread-chip">{folderChip}</span>}
        {showTime && <span className="dk-thread-meta">{formatAge(conversation.updatedAt, now)}</span>}
      </button>
      )}
      <button className={"dk-icon-btn dk-thread-pin" + (pinned ? " on" : "")} aria-label={`${pinned ? "Unpin" : "Pin"} ${title}`} aria-pressed={pinned} title={pinned ? "Unpin" : "Pin"}
        onClick={() => onPin(id, !pinned)}>
        <Icon name="pin" size={13} />
      </button>
      <button ref={more} className="dk-icon-btn dk-thread-more" aria-label={`Actions for ${title}`} aria-haspopup="menu" aria-expanded={menu}
        onClick={() => setMenu(value => !value)}>
        <Icon name="more" size={14} />
      </button>
      {menu && <DkMenu anchor={more} items={items} align="end" label="Conversation actions" onClose={() => setMenu(false)} />}
    </div>
  );
});

/** Folder group sequence for this page load; module level so it survives the sidebar unmounting. */
export const sessionFolderOrder: { current: readonly string[] } = { current: [] };

function SidebarView(props: SidebarProps) {
  const { conversations, activeId, runningIds, attention, prefs, setPrefs } = props;
  const now = useNow(60_000);
  const [filterMenu, setFilterMenu] = React.useState(false);
  const filterButton = React.useRef<HTMLButtonElement>(null);
  const [deleting, setDeleting] = React.useState<ConversationSummary>();
  const { folders, currentFolderId, switching } = props;
  const grouping = effectiveGroupBy(prefs.groupBy, folders);
  // Groups keep the order they had when first shown: chatting (or selecting) never reorders them, even if this panel
  // is hidden and shown again. The sequence lives outside the component, so only a reload re-sorts by recency.
// A move shows at once; the host's list is the truth and replaces it as soon as it arrives (or after a moment).
  const [optimisticGroups, setOptimisticGroups] = React.useState<readonly string[]>();
  const [optimisticPins, setOptimisticPins] = React.useState<readonly string[]>();
  const groupOrderKey = (props.groupOrder ?? []).join("|");
  React.useEffect(() => { setOptimisticGroups(undefined); }, [groupOrderKey]);
  React.useEffect(() => { if (!optimisticGroups) return; const timer = setTimeout(() => setOptimisticGroups(undefined), 2500); return () => clearTimeout(timer); }, [optimisticGroups]);
  const pinOrderKey = conversations.filter(c => c.pinnedAt).map(c => c.id + ":" + (c.pinOrder ?? "")).join("|");
  React.useEffect(() => { setOptimisticPins(undefined); }, [pinOrderKey]);
  React.useEffect(() => { if (!optimisticPins) return; const timer = setTimeout(() => setOptimisticPins(undefined), 2500); return () => clearTimeout(timer); }, [optimisticPins]);
  const shownConversations = React.useMemo(() => optimisticPins ? conversations.map(c => optimisticPins.includes(c.id) ? { ...c, pinOrder: optimisticPins.indexOf(c.id) } : c) : conversations, [conversations, optimisticPins]);
  const manualOrder = optimisticGroups ?? props.groupOrder;
  const groups = React.useMemo(() => buildGroups(shownConversations, runningIds, prefs, now, { folders, currentFolderId, folderOrder: sessionFolderOrder.current, manualOrder }), [shownConversations, runningIds, prefs, now, folders, currentFolderId, manualOrder]);
  // Reordering: folder groups (folder grouping only; Pinned is never part of it) and the pinned chats themselves.
  const [announcement, setAnnouncement] = React.useState("");
  const groupKeys = reorderableGroupKeys(groups);
  const pinnedGroup = groups.find(group => group.key === "pinned");
  const pinnedIds = (pinnedGroup?.items ?? []).map(c => c.id);
  const groupReorder = useReorder({
    kind: "group", ids: groupKeys, enabled: !!props.onSetGroupOrder && canReorderGroups(groups, grouping), hintId: REORDER_HINT_ID,
    onMove: (key, index) => { const next = groupOrderAfterMove(groups, key, index); setOptimisticGroups(next); props.onSetGroupOrder?.(next); },
    describe: key => groups.find(group => group.key === key)?.label ?? "folder", announce: setAnnouncement,
    probe: el => (el.querySelector(".dk-folder-head") as HTMLElement | null) ?? el,
  });
  const pinReorder = useReorder({
    kind: "pin", ids: pinnedIds, enabled: !!props.onReorderPinned && canReorderPinned(prefs) && pinnedIds.length > 1, hintId: REORDER_HINT_ID,
    onMove: (id, index) => { const next = pinnedOrderAfterMove(pinnedGroup?.items ?? [], id, index); setOptimisticPins(next); props.onReorderPinned?.(next); },
    describe: id => conversations.find(c => c.id === id)?.title ?? "chat", announce: setAnnouncement,
  });
  const reorderRefs = React.useRef({ pin: pinReorder, group: groupReorder });
  reorderRefs.current = { pin: pinReorder, group: groupReorder };
  const pinDnd = React.useMemo<PinDnd>(() => ({
    handle: id => reorderRefs.current.pin.handleProps(id),
    target: id => reorderRefs.current.pin.targetProps(id),
    move: (id, delta) => reorderRefs.current.pin.move(id, delta),
  }), []);
  React.useEffect(() => { if (conversations.length > 0) sessionFolderOrder.current = rememberFolderOrder(sessionFolderOrder.current, groups); }, [groups, conversations.length]);
  // Folder chips tell folders apart when the list is not grouped by folder, and always name the folder of a pinned session.
  const chips = React.useMemo(() => folders && folders.length > 1 && grouping !== "folder" ? folderLabels(folders) : undefined, [folders, grouping]);
  const pinChips = React.useMemo(() => folders && folders.length > 0 ? folderLabels(folders) : undefined, [folders]);
  const closedForks = React.useMemo(() => new Set(prefs.collapsedForks ?? []), [prefs.collapsedForks]);
  // Opening a session (a fresh fork, search, another window) reveals it: its collapsed parents expand.
  React.useEffect(() => {
    if (!activeId) return;
    const hidden = ancestorIds(latest.current.conversations, activeId).filter(id => closedForks.has(id));
    if (hidden.length) setPrefs(previous => ({ ...previous, collapsedForks: (previous.collapsedForks ?? []).filter(id => !hidden.includes(id)) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a change of the open session reveals it
  }, [activeId]);
  const [showAll, setShowAll] = React.useState<ReadonlySet<string>>(() => new Set());
  const [pending, setPending] = React.useState<string>();
  React.useEffect(() => { if (!switching) setPending(undefined); }, [switching]);
  const set = (patch: Partial<SidebarPrefs>) => setPrefs(previous => ({ ...previous, ...patch }));
  const latest = React.useRef(props);
  latest.current = props;
  const rowActions = React.useMemo(() => ({
    onSelect: (id: string) => { setPending(id); latest.current.onSelect(id); },
    onPin: (id: string, value: boolean) => {
      latest.current.onPin(id, value);
      // A pin made in the old per-window list is superseded by the session's own.
      setPrefs(previous => previous.pins.includes(id) ? { ...previous, pins: previous.pins.filter(pin => pin !== id) } : previous);
    },
    onToggleFork: (id: string) => setPrefs(previous => ({ ...previous, collapsedForks: toggleFork(previous.collapsedForks ?? [], id) })),
    onFork: (id: string) => latest.current.onFork(id),
    onExport: (id: string, format?: "json" | "markdown") => latest.current.onExport(id, format),
    onArchive: (id: string) => latest.current.onArchive(id),
    onDelete: (conversation: ConversationSummary) => setDeleting(conversation),
    onRename: (id: string, title: string) => latest.current.onRename?.(id, title),
  }), [setPrefs]);
  const groupLabel = (id: GroupBy) => id === "folder" ? "Folder" : id === "date" ? "Date" : id === "status" ? "Status" : "None";
  const forkLabel = (id: ForkMode) => id === "nested" ? "Nested under parent" : "As separate chats";
  const sortLabel = (id: SortBy) => id === "updated" ? "Last updated" : "Name";
  const filterItems: DkMenuItem[] = [
    { kind: "submenu", label: "Group by", hint: groupLabel(grouping), items: (["folder", "date", "status", "none"] as GroupBy[]).filter(id => id !== "folder" || !!folders).map((id): DkMenuItem => ({
      kind: "radio", label: groupLabel(id), checked: grouping === id, onSelect: () => set({ groupBy: id }),
    })) },
    { kind: "submenu", label: "Forks", hint: forkLabel(prefs.forks ?? "nested"), items: (["nested", "separate"] as ForkMode[]).map((id): DkMenuItem => ({ kind: "radio", label: forkLabel(id), checked: (prefs.forks ?? "nested") === id, onSelect: () => set({ forks: id }) })) },
    { kind: "submenu", label: "Sort by", hint: sortLabel(prefs.sortBy), items: (["updated", "name"] as SortBy[]).map((id): DkMenuItem => ({ kind: "radio", label: sortLabel(id), checked: prefs.sortBy === id, onSelect: () => set({ sortBy: id }) })) },
    { kind: "separator" },
    { kind: "check", label: "Show time", checked: prefs.showTime, keepOpen: true, onSelect: () => set({ showTime: !prefs.showTime }) },
    { kind: "separator" },
    groups.length > 0 && groups.every(group => prefs.collapsed.includes(group.key))
      ? { label: "Expand all", icon: "expand", onSelect: () => set({ collapsed: [] }) }
      : { label: "Collapse all", icon: "collapse", disabled: groups.length === 0, onSelect: () => set({ collapsed: groups.map(group => group.key) }) },
  ];
  // One-time move of this window's old pins into the sessions themselves.
  React.useEffect(() => {
    if (!prefs.pins.length || !conversations.length) return;
    const known = new Map(conversations.map(c => [c.id, c] as const));
    const moved = prefs.pins.filter(id => known.has(id));
    if (!moved.length) return;
    for (const id of moved) if (!known.get(id)!.pinnedAt) latest.current.onPin(id, true);
    setPrefs(previous => ({ ...previous, pins: previous.pins.filter(id => !moved.includes(id)) }));
  }, [conversations, prefs.pins, setPrefs]);
  const hasAny = groups.length > 0;
  const pinDndOn = !!props.onReorderPinned && canReorderPinned(prefs) && pinnedIds.length > 1;
  return (
    <nav className="dk-sidebar" aria-label="Conversations" aria-busy={switching || undefined}>
      <div className="dk-brand-row">
        <span className="dk-brand"><img src={document.getElementById("root")?.dataset.icon} alt="" /><span className="dk-brand-name">OpenCursor</span></span>
        <button className="dk-icon-btn dk-brand-search" data-dk="search" aria-label="Search" aria-keyshortcuts="Control+K" title="Search (Ctrl+K)" onClick={props.onSearch}><Icon name="search" size={17} /></button>
      </div>
      <div className="dk-nav">
        <button className="dk-nav-item" data-dk="new" onClick={props.onNew}><Icon name="edit" size={17} /><span>New chat</span></button>
        <button className="dk-nav-item" data-dk="customize" onClick={props.onCustomize}><Icon name="sparkle" size={17} /><span>Customize</span></button>
      </div>
      <div className="dk-threads-head">
        <span className="dk-threads-title">{grouping === "folder" ? "Projects" : "Recents"}</span>
        <button ref={filterButton} className="dk-icon-btn" aria-label="Filter and sort" title="Filter and sort" aria-haspopup="menu" aria-expanded={filterMenu}
          onClick={() => setFilterMenu(value => !value)}>
          <Icon name="filter" size={14} />
        </button>
        {filterMenu && <DkMenu anchor={filterButton} align="end" items={filterItems} label="Filter and sort" onClose={() => setFilterMenu(false)} />}
      </div>
      <div className="dk-threads">
        {!hasAny && <div className="dk-empty">{folders && conversations.length === 0 && switching ? "Loading sessions…" : "No conversations yet."}</div>}
        {groups.map(group => {
          const closed = prefs.collapsed.includes(group.key);
          const folder = group.folder;
          // Long groups show the first top-level rows only, plus the one holding the open session when it lies further down.
          const activeIndex = group.items.findIndex(c => c.id === activeId || (!!activeId && descendantIds(group.children, c.id).includes(activeId)));
          const rowLimit = folder ? FOLDER_ROWS : RECENT_ROWS;
          const limited = group.key !== "pinned" && !showAll.has(group.key) && group.items.length > rowLimit;
          const shownItems = limited ? [...group.items.slice(0, rowLimit), ...(activeIndex >= rowLimit ? [group.items[activeIndex]] : [])] : group.items;
          const rows: TreeRow[] = flattenRows(shownItems, group.children, closedForks, runningIds, activeId);
          const toggle = () => set({ collapsed: toggleCollapsed(prefs.collapsed, group.key) });
          return (
            <section key={group.key} className={"dk-group" + (folder ? " dk-folder" : "") + (folder?.missing ? " is-missing" : "") + (folder && groupReorder.dragging === group.key ? " is-dragging" : "") + (folder ? " " + groupReorder.indicatorClass(group.key) : "")} aria-label={group.label}
              style={folder && groupReorder.shiftOf(group.key) ? { "--dk-shift": groupReorder.shiftOf(group.key) + "px" } as React.CSSProperties : undefined}
              data-flip-kind={folder ? "group" : undefined} data-flip-id={folder ? group.key : undefined}
              {...(folder ? groupReorder.targetProps(group.key) : undefined)}>
              {folder ? (
                <FolderHeader group={group} closed={closed} onToggle={toggle}
                  onNewChat={() => props.onNewInFolder?.(folder.folderId)} onAction={action => props.onFolderAction?.(folder.folderId, action)}
                  dragProps={groupReorder.handleProps(group.key)}
                  onMove={groupReorder.handleProps(group.key) ? delta => groupReorder.move(group.key, delta) : undefined} canUp={groupReorder.canMove(group.key, -1)} canDown={groupReorder.canMove(group.key, 1)}
                  onResetOrder={props.onSetGroupOrder && (props.groupOrder?.length ?? 0) > 0 ? () => { setOptimisticGroups([]); props.onSetGroupOrder?.([]); setAnnouncement("Folder order reset"); } : undefined} />
              ) : (
                <button className="dk-group-label" aria-expanded={!closed} onClick={toggle}>
                  <Icon name={closed ? "chevR" : "chevD"} size={11} />{group.label}<span className="dk-group-count">{group.total}</span>
                </button>
              )}
              {!closed && rows.map((row, rowIndex) => {
                const c = row.conversation;
                // A fork slides with its top-level parent so the thread never detaches from it mid-drag.
                let shiftId = c.id;
                if (group.key === "pinned" && row.depth) for (let back = rowIndex - 1; back >= 0; back--) if (!rows[back].depth) { shiftId = rows[back].conversation.id; break; }
                // A fork sits under its parent: a chip would only repeat the parent's folder.
                const chip = row.depth ? undefined : group.key === "pinned" ? pinChips?.get(c.folderId ?? "") : chips?.get(c.folderId ?? "");
                return (
                  <ThreadRow key={c.id} conversation={c} active={c.id === activeId} running={row.running} attention={attention?.get(c.id)} pinned={!!c.pinnedAt || prefs.pins.includes(c.id)}
                    depth={row.depth} kids={row.kids} closed={row.closed} last={row.last} containsActive={row.containsActive}
                    showTime={prefs.showTime} folderChip={chip} busy={switching && pending === c.id} now={now} {...rowActions} onRename={props.onRename ? rowActions.onRename : undefined}
                    reorderable={group.key === "pinned" && row.depth === 0 && pinDndOn} pinDnd={pinDnd} dragging={pinReorder.dragging === c.id} dropClass={pinReorder.indicatorClass(c.id)} shift={pinReorder.shiftOf(shiftId)} flip={group.key === "pinned"}
                    canUp={pinReorder.canMove(c.id, -1)} canDown={pinReorder.canMove(c.id, 1)} />
                );
              })}
              {!closed && limited && group.items.length > shownItems.length && (
                <button className="dk-folder-more-rows" onClick={() => setShowAll(previous => new Set(previous).add(group.key))}>
                  Show {group.items.length - shownItems.length} more
                </button>
              )}
              {!closed && folder && group.total === 0 && <div className="dk-folder-empty">No chats yet</div>}
            </section>
          );
        })}
      </div>
      <div className="dk-sidebar-foot">
        <span className="dk-profile">
          <span className="dk-avatar" aria-hidden="true"><img src={document.getElementById("root")?.dataset.icon} alt="" /></span>
          <span className="dk-profile-text">
            <span className="dk-profile-name">OpenCursor</span>
            <span className="dk-profile-sub">{folders?.find(folder => folder.id === props.currentFolderId)?.name ?? "Local agent"}</span>
          </span>
        </span>
        <button className="dk-icon-btn" data-dk="settings" title="Settings (Ctrl+,)" aria-label="Settings" onClick={props.onSettings}><Icon name="settings" size={17} /></button>
      </div>
      <span id={REORDER_HINT_ID} hidden>Press Alt+Up or Alt+Down to move</span>
      <div className="dk-sr-live" role="status" aria-live="polite">{announcement}</div>
      {deleting && (
        <ConfirmDialog title="Delete conversation?" confirmLabel="Delete" danger
          body={<>“{deleting.title}” and its history will be permanently deleted.</>}
          onCancel={() => setDeleting(undefined)}
          onConfirm={() => { const id = deleting.id; setDeleting(undefined); props.onDelete(id); }} />
      )}
    </nav>
  );
}

/** Drag/keyboard handle on the sidebar's right edge. */
export function SidebarResizer({ width, onWidth }: { width: number; onWidth(width: number): void }) {
  const drag = React.useRef<{ x: number; width: number; release: () => void }>(null);
  const end = () => { drag.current?.release(); drag.current = null; };
  React.useEffect(() => end, []);
  return (
    <div className="dk-resize" role="separator" aria-orientation="vertical" aria-label="Resize sidebar" aria-valuenow={width} aria-valuemin={232} aria-valuemax={420} tabIndex={0}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width, release: acquireOverlay() };
      }}
      onPointerMove={event => { if (drag.current) onWidth(clampSidebarWidth(drag.current.width + event.clientX - drag.current.x)); }}
      onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
      onDoubleClick={() => onWidth(SIDEBAR_DEFAULT)}
      onKeyDown={event => {
        if (event.key === "ArrowLeft") { event.preventDefault(); onWidth(clampSidebarWidth(width - 16)); }
        else if (event.key === "ArrowRight") { event.preventDefault(); onWidth(clampSidebarWidth(width + 16)); }
      }} />
  );
}

// Memoised: the window frame renders on every streamed frame of the chat, and this part does not depend on the transcript.
export const Sidebar = React.memo(SidebarView);
