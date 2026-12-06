/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import type { SessionFolder } from "@opencursor/core/shared/sessionFolders";
import type { ConversationSummary } from "../../types";
import { ancestorIds, buildGroups, DEFAULT_SIDEBAR_PREFS, descendantIds, flattenRows, folderOrderOf, isSidebarPrefs, rememberFolderOrder, toggleFork } from "./sidebarModel";

const NOW = new Date(2026, 5, 15, 12, 0, 0).getTime();
const HOUR = 3_600_000;
const conv = (id: string, folderId: string, ago: number, extra: Partial<ConversationSummary> = {}): ConversationSummary => ({ id, title: id, updatedAt: NOW - ago, folderId, ...extra });
const folder = (id: string, name: string, extra: Partial<SessionFolder> = {}): SessionFolder => ({ id, kind: "folder", path: `C:/work/${name}`, name, current: false, count: 1, lastActivityAt: 0, ...extra });
const folders = [folder("a", "alpha"), folder("b", "beta"), folder("c", "gamma")];
const base = { groupBy: "folder" as const, sortBy: "updated" as const, pins: [] as string[] };
const ids = (list: readonly ConversationSummary[]) => list.map(c => c.id);

describe("pinned group", () => {
  const list = [conv("a1", "a", 5 * HOUR), conv("b1", "b", 2 * HOUR, { pinnedAt: NOW - HOUR }), conv("c1", "c", HOUR, { pinnedAt: NOW - 3 * HOUR }), conv("c2", "c", 4 * HOUR)];

  it.each(["folder", "date", "status", "none"] as const)("is the first group when grouping by %s and holds pinned sessions only", groupBy => {
    const groups = buildGroups(list, new Set(), { ...base, groupBy }, NOW, { folders });
    expect(groups[0].key).toBe("pinned");
    expect(ids(groups[0].items)).toEqual(["b1", "c1"]);
    const others = groups.slice(1).flatMap(g => ids(g.items));
    expect(others.sort()).toEqual(["a1", "c2"]);
  });

  it("orders pins by pin time, newest pin first, and ignores updatedAt", () => {
    const groups = buildGroups(list, new Set(), base, NOW, { folders });
    expect(ids(groups[0].items)).toEqual(["b1", "c1"]);
    const swapped = buildGroups([{ ...list[1], pinnedAt: NOW - 9 * HOUR }, list[2]], new Set(), base, NOW, { folders });
    expect(ids(swapped[0].items)).toEqual(["c1", "b1"]);
  });

  it("drops a folder group whose only sessions are pinned, and still counts what it shows", () => {
    const groups = buildGroups(list, new Set(), base, NOW, { folders });
    expect(groups.map(g => g.label)).toEqual(["Pinned", "gamma", "alpha"]);
    expect(groups.map(g => g.total)).toEqual([2, 1, 1]);
  });

  it("keeps honouring pins from the old per-window list", () => {
    const groups = buildGroups([conv("a1", "a", HOUR), conv("a2", "a", 2 * HOUR)], new Set(), { ...base, pins: ["a2"] }, NOW, { folders });
    expect(ids(groups[0].items)).toEqual(["a2"]);
  });

  it("does not hide an archived pinned session behind a group", () => {
    const groups = buildGroups([conv("p", "a", HOUR, { pinnedAt: 1, archivedAt: NOW })], new Set(), base, NOW, { folders });
    expect(groups).toHaveLength(0);
  });
});

describe("folder order", () => {
  const list = [conv("a1", "a", 5 * HOUR), conv("b1", "b", 3 * HOUR), conv("c1", "c", HOUR)];
  const withCurrent = (id: string) => folders.map(f => ({ ...f, current: f.id === id }));

  it("does not float the current folder or the active session's folder", () => {
    for (const current of ["a", "b", "c"]) {
      const groups = buildGroups(list, new Set(), base, NOW, { folders: withCurrent(current), currentFolderId: current });
      expect(groups.map(g => g.folder?.folderId)).toEqual(["c", "b", "a"]);
      expect(groups.find(g => g.folder?.folderId === current)?.folder?.current).toBe(true);
    }
  });

  it("keeps the remembered sequence while a session in a lower folder gets newer", () => {
    const first = buildGroups(list, new Set(), base, NOW, { folders });
    const order = folderOrderOf(first);
    expect(order).toEqual(["c", "b", "a"]);
    const chatted = [conv("a1", "a", 0), list[1], list[2]];
    expect(buildGroups(chatted, new Set(), base, NOW, { folders }).map(g => g.folder?.folderId)).toEqual(["a", "c", "b"]);
    expect(buildGroups(chatted, new Set(), base, NOW, { folders, folderOrder: order }).map(g => g.folder?.folderId)).toEqual(["c", "b", "a"]);
  });

  it("remembers the place of a folder that briefly has no group", () => {
    let order = rememberFolderOrder([], buildGroups(list, new Set(), base, NOW, { folders }));
    expect(order).toEqual(["c", "b", "a"]);
    const gone = buildGroups([list[0], list[2]], new Set(), base, NOW, { folders, folderOrder: order });
    order = rememberFolderOrder(order, gone);
    expect(order).toEqual(["c", "b", "a"]);
    expect(buildGroups(list, new Set(), base, NOW, { folders, folderOrder: order }).map(g => g.folder?.folderId)).toEqual(["c", "b", "a"]);
    expect(rememberFolderOrder(order, buildGroups([...list, conv("d1", "d", 9 * HOUR)], new Set(), base, NOW, { folders: [...folders, folder("d", "delta")] }))).toEqual(["c", "b", "a", "d"]);
  });

  it("orders a list that arrives in stages like one that arrives whole", () => {
    const staged = [conv("a1", "a", 0), conv("b1", "b", HOUR), conv("c1", "c", 2 * HOUR)];
    let order = rememberFolderOrder([], buildGroups([staged[0]], new Set(), base, NOW, { folders }));
    order = rememberFolderOrder(order, buildGroups(staged, new Set(), base, NOW, { folders, folderOrder: order }));
    expect(buildGroups(staged, new Set(), base, NOW, { folders, folderOrder: order }).map(g => g.folder?.folderId)).toEqual(["a", "b", "c"]);
  });

  it("ignores archived sessions when ranking folders", () => {
    const l = [conv("a1", "a", 20 * HOUR), conv("af", "a", 0, { archivedAt: NOW }), conv("b1", "b", HOUR)];
    expect(buildGroups(l, new Set(), base, NOW, { folders }).map(g => g.folder?.folderId)).toEqual(["b", "a"]);
  });

  it("puts a folder the sequence does not know yet first", () => {
    const groups = buildGroups(list, new Set(), base, NOW, { folders, folderOrder: ["b", "a"] });
    expect(groups.map(g => g.folder?.folderId)).toEqual(["c", "b", "a"]);
  });
});

describe("fork tree", () => {
  const tree = [
    conv("root", "a", 6 * HOUR),
    conv("kid1", "a", 5 * HOUR, { forkedFrom: "root" }),
    conv("kid2", "a", 4 * HOUR, { forkedFrom: "root" }),
    conv("grand", "a", 3 * HOUR, { forkedFrom: "kid1" }),
    conv("solo", "a", 7 * HOUR),
  ];

  it("hangs forks below their parent to any depth, newest fork first", () => {
    const [group] = buildGroups(tree, new Set(), base, NOW, { folders });
    expect(ids(group.items)).toEqual(["root", "solo"]);
    expect(ids(group.children!.get("root")!)).toEqual(["kid2", "kid1"]);
    expect(ids(group.children!.get("kid1")!)).toEqual(["grand"]);
    expect(group.total).toBe(5);
    expect(descendantIds(group.children, "root").sort()).toEqual(["grand", "kid1", "kid2"]);
  });

  it("ranks a tree by its newest member", () => {
    const [group] = buildGroups([...tree.slice(0, 4), conv("solo", "a", 4.5 * HOUR)], new Set(), base, NOW, { folders });
    expect(ids(group.items)).toEqual(["root", "solo"]);
    const newer = buildGroups([...tree.slice(0, 3), conv("grand", "a", 0, { forkedFrom: "kid1" }), conv("solo", "a", HOUR)], new Set(), base, NOW, { folders })[0];
    expect(ids(newer.items)).toEqual(["root", "solo"]);
  });

  it("lists forks like any other chat in separate mode", () => {
    const [group] = buildGroups(tree, new Set(), { ...base, forks: "separate" }, NOW, { folders });
    expect(ids(group.items)).toEqual(["grand", "kid2", "kid1", "root", "solo"]);
    expect(group.children).toBeUndefined();
  });

  it("promotes forks to top level when the parent is archived, deleted or never known", () => {
    const archived = buildGroups(tree.map(c => c.id === "root" ? { ...c, archivedAt: NOW } : c), new Set(), base, NOW, { folders })[0];
    expect(ids(archived.items).sort()).toEqual(["kid1", "kid2", "solo"]);
    expect(ids(archived.children!.get("kid1")!)).toEqual(["grand"]);
    const deleted = buildGroups(tree.filter(c => c.id !== "root"), new Set(), base, NOW, { folders })[0];
    expect(ids(deleted.items).sort()).toEqual(["kid1", "kid2", "solo"]);
    const legacy = buildGroups([conv("old", "a", HOUR)], new Set(), base, NOW, { folders })[0];
    expect(legacy.children).toBeUndefined();
  });

  it("breaks cycles and self references instead of losing sessions", () => {
    const loop = [conv("x", "a", HOUR, { forkedFrom: "y" }), conv("y", "a", 2 * HOUR, { forkedFrom: "x" }), conv("z", "a", 3 * HOUR, { forkedFrom: "z" })];
    const [group] = buildGroups(loop, new Set(), base, NOW, { folders });
    expect(ids(group.items).sort()).toEqual(["x", "y", "z"]);
    expect(ancestorIds(loop, "x")).toEqual(["y"]);
  });

  it("keeps forks with a pinned parent in Pinned, unless the fork is pinned itself", () => {
    const pinnedRoot = tree.map(c => c.id === "root" ? { ...c, pinnedAt: 10 } : c);
    const groups = buildGroups(pinnedRoot, new Set(), base, NOW, { folders });
    expect(groups.map(g => g.key)).toEqual(["pinned", "folder:a"]);
    expect(ids(groups[0].items)).toEqual(["root"]);
    expect(groups[0].total).toBe(4);
    expect(ids(groups[1].items)).toEqual(["solo"]);
    const forkPinned = buildGroups(tree.map(c => c.id === "kid2" ? { ...c, pinnedAt: 10 } : c), new Set(), base, NOW, { folders });
    expect(ids(forkPinned[0].items)).toEqual(["kid2"]);
    expect(ids(forkPinned[1].items)).toEqual(["root", "solo"]);
    expect(ids(forkPinned[1].children!.get("root")!)).toEqual(["kid1"]);
  });

  it("nests a pinned fork under a pinned parent", () => {
    const both = tree.map(c => c.id === "root" || c.id === "kid1" ? { ...c, pinnedAt: 10 } : c);
    const groups = buildGroups(both, new Set(), base, NOW, { folders });
    expect(ids(groups[0].items)).toEqual(["root"]);
    expect(ids(groups[0].children!.get("root")!)).toEqual(["kid2", "kid1"]);
  });

  it("files a tree under the status of any running member", () => {
    const groups = buildGroups(tree, new Set(["grand"]), { ...base, groupBy: "status" }, NOW, { folders });
    expect(groups.map(g => [g.key, ids(g.items)])).toEqual([["running", ["root"]], ["idle", ["solo"]]]);
  });

  it("flattens to rows with depth, connectors, collapse and rolled-up running/active", () => {
    const [group] = buildGroups(tree, new Set(), base, NOW, { folders });
    const open = flattenRows(group.items, group.children, new Set(), new Set(), undefined);
    expect(open.map(r => [r.conversation.id, r.depth, r.kids, r.last])).toEqual([
      ["root", 0, 2, false], ["kid2", 1, 0, false], ["kid1", 1, 1, true], ["grand", 2, 0, true], ["solo", 0, 0, true],
    ]);
    const shut = flattenRows(group.items, group.children, new Set(["root"]), new Set(["grand"]), "kid2");
    expect(shut.map(r => r.conversation.id)).toEqual(["root", "solo"]);
    expect(shut[0]).toMatchObject({ closed: true, running: true, containsActive: true });
    expect(shut[1]).toMatchObject({ closed: false, running: false, containsActive: false });
    const midShut = flattenRows(group.items, group.children, new Set(["kid1"]), new Set(["grand"]), undefined);
    expect(midShut.find(r => r.conversation.id === "kid1")).toMatchObject({ closed: true, running: true });
    expect(midShut.find(r => r.conversation.id === "root")).toMatchObject({ closed: false, running: false });
  });
});

describe("prefs", () => {
  it("accepts prefs saved before forks existed and validates the new fields", () => {
    const { forks, collapsedForks, ...older } = DEFAULT_SIDEBAR_PREFS;
    expect(isSidebarPrefs(older)).toBe(true);
    expect(isSidebarPrefs({ ...older, forks: "separate", collapsedForks: ["x"] })).toBe(true);
    expect(isSidebarPrefs({ ...older, forks: "sideways" })).toBe(false);
    expect(isSidebarPrefs({ ...older, collapsedForks: [1] })).toBe(false);
  });

  it("toggles a collapsed fork", () => {
    expect(toggleFork([], "p")).toEqual(["p"]);
    expect(toggleFork(["p", "q"], "p")).toEqual(["q"]);
  });
});
