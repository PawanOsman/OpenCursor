/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure model of the conversation list: grouping, sorting and relative times.
import { DEFAULT_GROUP_BY, folderGroupKey, GROUP_BY_VALUES, type FolderGroupBy, type SessionFolder } from "@opencursor/core/shared/sessionFolders";
import type { ConversationSummary } from "../../types";
import { readStored } from "../storage";

export type GroupBy = FolderGroupBy;
export type SortBy = "updated" | "name";

export interface SidebarPrefs {
  open: boolean;
  width: number;
  groupBy: GroupBy;
  sortBy: SortBy;
  showTime: boolean;
  /** Keys of collapsed groups. */
  collapsed: string[];
  /** Pinned conversation ids (kept per window, not by the backend). */
  pins: string[];
  /** How forks are listed. Absent in prefs saved before forks were nested: "nested". */
  forks?: ForkMode;
  /** Ids of parents whose fork subtree is collapsed. Absent in older prefs. */
  collapsedForks?: string[];
}

export const SIDEBAR_MIN = 232;
export const SIDEBAR_MAX = 420;
export const SIDEBAR_DEFAULT = 272;

export const DEFAULT_SIDEBAR_PREFS: SidebarPrefs = {
  open: true, width: SIDEBAR_DEFAULT, groupBy: DEFAULT_GROUP_BY, sortBy: "updated", showTime: true, collapsed: [], pins: [], forks: "nested", collapsedForks: [],
};

/** Storage name of the prefs. v2 because the default grouping changed from "date" to "folder". */
export const SIDEBAR_PREFS_KEY = "sidebar.v2";

export const clampSidebarWidth = (width: number) => Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.round(width)));

// Folder group keys embed a path, so collapsed keys may be longer than a conversation id.
const isStrings = (value: unknown, maxLength = 200): value is string[] => Array.isArray(value) && value.length <= 500 && value.every(item => typeof item === "string" && item.length <= maxLength);

/** Rejects stale or hand-edited storage. */
export function isSidebarPrefs(value: unknown): value is SidebarPrefs {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.open === "boolean" && typeof v.width === "number" && Number.isFinite(v.width)
    && typeof v.groupBy === "string" && (GROUP_BY_VALUES as readonly string[]).includes(v.groupBy)
    && (v.sortBy === "updated" || v.sortBy === "name")
    && typeof v.showTime === "boolean" && isStrings(v.collapsed, 520) && isStrings(v.pins)
    && (v.forks === undefined || v.forks === "nested" || v.forks === "separate") && (v.collapsedForks === undefined || isStrings(v.collapsedForks));
}

/**
 * Prefs for the first paint. Reads the old "sidebar" entry once when there is no v2 entry yet: "date" was the
 * untouched default then, so it becomes the new default ("folder"); an explicit status/none is kept.
 */
export function loadInitialSidebarPrefs(): SidebarPrefs {
  const old = readStored<SidebarPrefs | null>("sidebar", null, (value): value is SidebarPrefs | null => isSidebarPrefs(value));
  if (!old) return DEFAULT_SIDEBAR_PREFS;
  return { ...old, groupBy: old.groupBy === "date" ? DEFAULT_GROUP_BY : old.groupBy };
}

/** Extra facts of a folder group's header. */
export interface FolderGroupInfo {
  folderId: string;
  kind: SessionFolder["kind"];
  /** Full path (tooltip); undefined for "No folder" and unknown folders. */
  path?: string;
  current: boolean;
  /** The folder no longer exists (or could not be recovered): its sessions are view-only. */
  missing: boolean;
  /** Any of its sessions is running right now. */
  running: boolean;
}

export interface ThreadGroup {
  key: string;
  label: string;
  /** Top-level rows. With nested forks the sessions below them are in `children`. */
  items: ConversationSummary[];
  /** Sessions in the group including nested forks (what the header counts). */
  total: number;
  /** Fork tree: parent id -> its direct forks, newest first. Absent when nothing is nested. */
  children?: ReadonlyMap<string, ConversationSummary[]>;
  /** Set on folder groups only. */
  folder?: FolderGroupInfo;
}

export interface GroupContext {
  /** Folder table from the host; absent in the VS Code extension. */
  folders?: readonly SessionFolder[];
  currentFolderId?: string;
  /** Folder group sequence from the previous render; keeps groups from reordering while you chat. */
  folderOrder?: readonly string[];
  /** The user's manual order of the folder groups (group keys `folder:<id>`, from the host). Folders in it come first, in this order. */
  manualOrder?: readonly string[];
}

/** "folder" needs the host's folder table; without one the list falls back to date buckets. */
export function effectiveGroupBy(groupBy: GroupBy, folders: readonly SessionFolder[] | undefined): GroupBy {
  return groupBy === "folder" && !folders ? "date" : groupBy;
}

const lastSegments = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "").split("/").filter(Boolean);

/** Display names by folder id; folders sharing a base name get their parent directory appended: "app (work)". */
export function folderLabels(folders: readonly SessionFolder[]): Map<string, string> {
  const counts = new Map<string, number>();
  for (const folder of folders) counts.set(folder.name.toLowerCase(), (counts.get(folder.name.toLowerCase()) ?? 0) + 1);
  const labels = new Map<string, string>();
  for (const folder of folders) {
    const parent = folder.path && (counts.get(folder.name.toLowerCase()) ?? 0) > 1 ? lastSegments(folder.path).slice(-2, -1)[0] : undefined;
    labels.set(folder.id, parent ? `${folder.name} (${parent})` : folder.name);
  }
  return labels;
}

const DAY = 86_400_000;

export function dateBucket(ts: number, now: number): { key: string; label: string } {
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  const start = today.getTime();
  if (ts >= start) return { key: "today", label: "Today" };
  if (ts >= start - DAY) return { key: "yesterday", label: "Yesterday" };
  if (ts >= start - 7 * DAY) return { key: "week", label: "Previous 7 days" };
  if (ts >= start - 30 * DAY) return { key: "month", label: "Previous 30 days" };
  return { key: "older", label: "Older" };
}

/** Compact age for a row: now, 5m, 3h, 2d, 6w, 4mo, 2y. */
export function formatAge(ts: number, now: number): string {
  const s = Math.max(0, Math.floor((now - ts) / 1000));
  if (s < 60) return "now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  if (d < 30) return `${Math.floor(d / 7)}w`;
  if (d < 365) return `${Math.floor(d / 30)}mo`;
  return `${Math.floor(d / 365)}y`;
}

function sorter(sortBy: SortBy) {
  return sortBy === "name"
    ? (a: ConversationSummary, b: ConversationSummary) => a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true }) || b.updatedAt - a.updatedAt
    : (a: ConversationSummary, b: ConversationSummary) => b.updatedAt - a.updatedAt;
}

/** Whether forks sit under the session they were forked from, or are listed like any other chat. */
export type ForkMode = "nested" | "separate";
export const FORK_MODES: readonly ForkMode[] = ["nested", "separate"];

export interface GroupOptions {
  /** Defaults to "nested". */
  forks?: ForkMode;
}

/**
 * Order inside Pinned: dragged positions (`pinOrder`, ascending) when both have one; otherwise a fresh pin (no position yet)
 * comes before the placed ones, and fresh pins go newest first. 0 = tie (the caller breaks it).
 */
export function comparePinned(a: ConversationSummary, b: ConversationSummary): number {
  const ao = typeof a.pinOrder === "number", bo = typeof b.pinOrder === "number";
  if (ao && bo) return a.pinOrder! - b.pinOrder!;
  if (ao !== bo) return ao ? 1 : -1;
  return (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
}

const subtreeLatest = (tree: ReadonlyMap<string, ConversationSummary[]>, c: ConversationSummary): number => {
  let latest = c.updatedAt;
  for (const child of tree.get(c.id) ?? []) latest = Math.max(latest, subtreeLatest(tree, child));
  return latest;
};

/** Ids of every session below `id` (children, grandchildren...). */
export function descendantIds(tree: ReadonlyMap<string, ConversationSummary[]> | undefined, id: string): string[] {
  const out: string[] = [];
  const walk = (parent: string) => { for (const child of tree?.get(parent) ?? []) { out.push(child.id); walk(child.id); } };
  walk(id);
  return out;
}

/** The chain of sessions above `id` (nearest parent first), following `forkedFrom` through the given list. Cycle safe. */
export function ancestorIds(conversations: readonly ConversationSummary[], id: string): string[] {
  const byId = new Map(conversations.map(c => [c.id, c] as const));
  const out: string[] = [];
  const seen = new Set([id]);
  for (let parent = byId.get(id)?.forkedFrom; parent && byId.has(parent) && !seen.has(parent); parent = byId.get(parent)?.forkedFrom) { out.push(parent); seen.add(parent); }
  return out;
}

/**
 * Builds the visible groups. Archived conversations are hidden. Pinned ones (`pinnedAt`, or a legacy per-window pin)
 * form their own first group whatever the grouping is and appear nowhere else. Empty groups are dropped, except
 * the current folder in folder mode (its header carries the new-chat button).
 *
 * Fork tree (`forks: "nested"`): a session whose `forkedFrom` parent is visible hangs below it and travels with it:
 * it lives in its parent's group, whatever its own status or age. Exceptions: a pinned fork whose parent is not pinned
 * surfaces in Pinned on its own; a parent that is archived, deleted or unknown leaves its children top-level;
 * cycles are broken. `group.items` holds the top-level rows, `group.children` the tree below them.
 *
 * Order is by recency, never by what is selected: the active session or folder does not float to the top.
 */
export function buildGroups(conversations: readonly ConversationSummary[], runningIds: ReadonlySet<string>, prefs: Pick<SidebarPrefs, "groupBy" | "sortBy" | "pins"> & GroupOptions, now: number, ctx: GroupContext = {}): ThreadGroup[] {
  const compare = sorter(prefs.sortBy);
  const visible = conversations.filter(c => !c.archivedAt);
  const legacy = new Set(prefs.pins);
  const isPinned = (c: ConversationSummary) => !!c.pinnedAt || legacy.has(c.id);
  const byId = new Map(visible.map(c => [c.id, c] as const));
  const nested = (prefs.forks ?? "nested") === "nested";
  const parentOf = (c: ConversationSummary): ConversationSummary | undefined => {
    const parent = nested && c.forkedFrom && c.forkedFrom !== c.id ? byId.get(c.forkedFrom) : undefined;
    if (!parent || (isPinned(c) && !isPinned(parent))) return undefined;
    // Both ends of a cycle stay top-level.
    let up: ConversationSummary | undefined = parent;
    for (let step = 0; up && step <= visible.length; step++) {
      if (up.id === c.id) return undefined;
      up = up.forkedFrom ? byId.get(up.forkedFrom) : undefined;
    }
    return parent;
  };
  const children = new Map<string, ConversationSummary[]>();
  const roots: ConversationSummary[] = [];
  for (const c of visible) {
    const parent = parentOf(c);
    if (!parent) { roots.push(c); continue; }
    const list = children.get(parent.id) ?? [];
    list.push(c);
    children.set(parent.id, list);
  }
  for (const list of children.values()) list.sort(compare);
  // A tree is as recent as its newest member, so a fork you are chatting in keeps its parent near the top.
  const latest = new Map(roots.map(c => [c.id, subtreeLatest(children, c)] as const));
  const rank = prefs.sortBy === "name" ? compare : (a: ConversationSummary, b: ConversationSummary) => (latest.get(b.id) ?? b.updatedAt) - (latest.get(a.id) ?? a.updatedAt);
  const make: GroupMaker = (key, label, items, folder) => ({
    key, label, items, total: items.reduce((sum, c) => sum + 1 + descendantIds(children, c.id).length, 0),
    ...(children.size ? { children } : {}), ...(folder ? { folder } : {}),
  });
  const groups: ThreadGroup[] = [];
  const pinnedItems = roots.filter(isPinned).sort(prefs.sortBy === "name" ? compare : (a, b) => comparePinned(a, b) || rank(a, b));
  if (pinnedItems.length) groups.push(make("pinned", "Pinned", pinnedItems));
  const rest = roots.filter(c => !isPinned(c)).sort(rank);
  const groupBy = effectiveGroupBy(prefs.groupBy, ctx.folders);
  if (groupBy === "none") {
    if (rest.length) groups.push(make("all", pinnedItems.length ? "Recents" : "All", rest));
    return groups;
  }
  if (groupBy === "folder") return [...groups, ...folderGroups(visible, rest, runningIds, prefs.sortBy, ctx, make, latest)];
  const buckets = new Map<string, { label: string; items: ConversationSummary[] }>();
  for (const c of rest) {
    const { key, label } = groupBy === "status"
      ? ([c.id, ...descendantIds(children, c.id)].some(id => runningIds.has(id)) ? { key: "running", label: "Running" } : { key: "idle", label: "Idle" })
      : dateBucket(latest.get(c.id) ?? c.updatedAt, now);
    const bucket = buckets.get(key) ?? { label, items: [] };
    bucket.items.push(c);
    buckets.set(key, bucket);
  }
  const order = groupBy === "status" ? ["running", "idle"] : ["today", "yesterday", "week", "month", "older"];
  groups.push(...[...buckets].map(([key, bucket]) => make(key, bucket.label, bucket.items)).sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)));
  return groups;
}

type GroupMaker = (key: string, label: string, items: ConversationSummary[], folder?: FolderGroupInfo) => ThreadGroup;

const UNASSIGNED = "unknown:unassigned";

/**
 * One group per folder, ordered by latest activity (or by name), unknown folders last. The current folder is NOT
 * moved to the front: it is only marked. `ctx.folderOrder` (the sequence the user has been looking at) keeps the
 * order fixed so groups do not jump while you chat; folders it does not know yet slot in by recency.
 */
function folderGroups(visible: readonly ConversationSummary[], rest: readonly ConversationSummary[], runningIds: ReadonlySet<string>, sortBy: SortBy, ctx: GroupContext, make: GroupMaker, latest: ReadonlyMap<string, number>): ThreadGroup[] {
  const table = new Map<string, SessionFolder>();
  for (const folder of ctx.folders ?? []) table.set(folder.id, folder);
  const idOf = (c: ConversationSummary) => c.folderId ?? UNASSIGNED;
  const itemsOf = new Map<string, ConversationSummary[]>();
  for (const c of rest) {
    const id = idOf(c);
    // A session whose folder the host did not list still shows up, under an unknown folder.
    if (!table.has(id)) table.set(id, { id, kind: "unknown", name: "Unknown folder", current: false, count: 0, lastActivityAt: 0 });
    const list = itemsOf.get(id) ?? [];
    list.push(c);
    itemsOf.set(id, list);
  }
  const isCurrent = (folder: SessionFolder) => folder.current || folder.id === ctx.currentFolderId;
  const shown = [...table.values()].filter(folder => isCurrent(folder) || itemsOf.has(folder.id));
  const labels = folderLabels(shown);
  // Only what the list shows counts (archived sessions and their updatedAt bump do not), pinned ones included.
  const activity = (folder: SessionFolder) => Math.max(0, ...visible.filter(c => idOf(c) === folder.id).map(c => latest.get(c.id) ?? c.updatedAt));
  const byName = (a: SessionFolder, b: SessionFolder) => (labels.get(a.id) ?? a.name).localeCompare(labels.get(b.id) ?? b.name, undefined, { sensitivity: "base", numeric: true });
  const rankOf = (folder: SessionFolder) => folder.kind === "unknown" ? 1 : 0;
  const recency = (a: SessionFolder, b: SessionFolder) => activity(b) - activity(a) || byName(a, b);
  shown.sort((a, b) => rankOf(a) - rankOf(b) || (sortBy === "name" ? byName(a, b) : recency(a, b)));
  if (sortBy !== "name" && ctx.folderOrder?.length) {
    // Folders the remembered sequence knows keep its order; the others slot in by recency (so a list that arrives in
    // stages ends up in the same order as one that arrives whole).
    const place = new Map(ctx.folderOrder.map((id, index) => [id, index] as const));
    const kept = shown.filter(folder => place.has(folder.id)).sort((a, b) => rankOf(a) - rankOf(b) || place.get(a.id)! - place.get(b.id)!);
    const fresh = shown.filter(folder => !place.has(folder.id));
    for (const folder of fresh) {
      const at = kept.findIndex(other => rankOf(other) > rankOf(folder) || (rankOf(other) === rankOf(folder) && recency(folder, other) < 0));
      kept.splice(at < 0 ? kept.length : at, 0, folder);
    }
    shown.splice(0, shown.length, ...kept);
  }
  if (ctx.manualOrder?.length) {
    // The user's own order wins over recency and over "sort by name"; folders it does not list follow, in the order computed above.
    const place = new Map(ctx.manualOrder.map((key, index) => [key, index] as const));
    const placed = shown.filter(folder => place.has(folderGroupKey(folder.id))).sort((a, b) => place.get(folderGroupKey(a.id))! - place.get(folderGroupKey(b.id))!);
    shown.splice(0, shown.length, ...placed, ...shown.filter(folder => !place.has(folderGroupKey(folder.id))));
  }
  return shown.map((folder): ThreadGroup => make(folderGroupKey(folder.id), labels.get(folder.id) ?? folder.name, itemsOf.get(folder.id) ?? [], {
    folderId: folder.id, kind: folder.kind, path: folder.path, current: isCurrent(folder),
    missing: folder.kind === "unknown" || folder.exists === false,
    running: visible.some(c => idOf(c) === folder.id && runningIds.has(c.id)),
  }));
}

/** The folder sequence shown by these groups. */
export const folderOrderOf = (groups: readonly ThreadGroup[]): string[] => groups.flatMap(group => group.folder ? [group.folder.folderId] : []);

/**
 * The sequence to remember after a render: what was remembered stays as it was (a folder that briefly has no group,
 * say because its only session is pinned, keeps its place), and folders seen for the first time are put next to
 * their neighbours in the groups.
 */
export function rememberFolderOrder(previous: readonly string[], groups: readonly ThreadGroup[]): string[] {
  const out = [...previous];
  const known = new Set(previous);
  let after = -1;
  for (const id of folderOrderOf(groups)) {
    if (!known.has(id)) { after += 1; out.splice(after, 0, id); known.add(id); } else after = out.indexOf(id);
  }
  return out.slice(0, 500);
}

export function toggleCollapsed(collapsed: readonly string[], key: string): string[] {
  return collapsed.includes(key) ? collapsed.filter(item => item !== key) : [...collapsed, key];
}

/** One visible row of a group once the fork tree is flattened. */
export interface TreeRow {
  conversation: ConversationSummary;
  depth: number;
  /** Direct forks below this row. */
  kids: number;
  /** Has forks and they are hidden. */
  closed: boolean;
  /** Last among its siblings (ends the tree connector). */
  last: boolean;
  /** Running itself, or (collapsed) through a hidden fork. */
  running: boolean;
  /** Collapsed, and the open session is among its hidden forks. */
  containsActive: boolean;
}

/** Depth-first rows of `items` and their forks; the forks of a collapsed parent are left out. */
export function flattenRows(items: readonly ConversationSummary[], tree: ReadonlyMap<string, ConversationSummary[]> | undefined, collapsed: ReadonlySet<string>, runningIds: ReadonlySet<string>, activeId?: string): TreeRow[] {
  const rows: TreeRow[] = [];
  const visit = (list: readonly ConversationSummary[], depth: number) => {
    list.forEach((conversation, index) => {
      const direct = tree?.get(conversation.id) ?? [];
      const closed = direct.length > 0 && collapsed.has(conversation.id);
      const hidden = closed ? descendantIds(tree, conversation.id) : [];
      rows.push({
        conversation, depth, kids: direct.length, closed, last: index === list.length - 1,
        running: runningIds.has(conversation.id) || hidden.some(id => runningIds.has(id)),
        containsActive: !!activeId && hidden.includes(activeId),
      });
      if (direct.length && !closed) visit(direct, depth + 1);
    });
  };
  visit(items, 0);
  return rows;
}

export function toggleFork(collapsed: readonly string[], id: string): string[] {
  return collapsed.includes(id) ? collapsed.filter(item => item !== id) : [...collapsed, id].slice(-500);
}

// ---- manual order (drag and drop, Move up / Move down) ------------------------------------------------------------------

/** `list` with `id` moved so that it ends up at `targetIndex` (clamped). Unknown ids leave the list as it was. */
export function moveItem<T>(list: readonly T[], id: T, targetIndex: number): T[] {
  const from = list.indexOf(id);
  if (from < 0) return [...list];
  const out = list.filter((_, index) => index !== from);
  out.splice(Math.max(0, Math.min(out.length, targetIndex)), 0, id);
  return out;
}

/** Final index of the dragged item when it is dropped before/after `overId` (indexes refer to the list without the dragged item). */
export function dropIndex(ids: readonly string[], draggedId: string, overId: string, position: "before" | "after"): number {
  const rest = ids.filter(id => id !== draggedId);
  const at = rest.indexOf(overId);
  return at < 0 ? rest.length : position === "before" ? at : at + 1;
}

/** Group keys that can be dragged: the folder groups in display order (Pinned and every non-folder group never take part). */
export const reorderableGroupKeys = (groups: readonly ThreadGroup[]): string[] => groups.filter(group => !!group.folder).map(group => group.key);

/** The complete folder order after moving `groupKey` to `targetIndex` among the displayed folder groups. Never contains "pinned". */
export function groupOrderAfterMove(groups: readonly ThreadGroup[], groupKey: string, targetIndex: number): string[] {
  return moveItem(reorderableGroupKeys(groups), groupKey, targetIndex);
}

/** Visible order of the top-level pinned rows after moving `id` to `targetIndex`. */
export function pinnedOrderAfterMove(items: readonly ConversationSummary[], id: string, targetIndex: number): string[] {
  return moveItem(items.map(c => c.id), id, targetIndex);
}

/** Folder groups can be reordered only in the folder grouping (date/status buckets are chronological) and with something to swap. */
export function canReorderGroups(groups: readonly ThreadGroup[], grouping: GroupBy): boolean {
  return grouping === "folder" && reorderableGroupKeys(groups).length > 1;
}

/** Pinned chats are reordered by hand only while the list is sorted by recency (sorting by name is alphabetical). */
export const canReorderPinned = (prefs: Pick<SidebarPrefs, "sortBy">): boolean => prefs.sortBy !== "name";
