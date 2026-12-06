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
import { buildGroups, canReorderGroups, canReorderPinned, comparePinned, dropIndex, groupOrderAfterMove, moveItem, pinnedOrderAfterMove, DEFAULT_SIDEBAR_PREFS } from "./sidebarModel";

const NOW = 1_000_000_000;
const conv = (id: string, folderId: string, ago: number, extra: Partial<ConversationSummary> = {}): ConversationSummary => ({ id, title: id, updatedAt: NOW - ago, folderId, ...extra });
const folder = (id: string, name: string, extra: Partial<SessionFolder> = {}): SessionFolder => ({ id, kind: "folder", path: `/w/${name}`, name, current: false, count: 1, lastActivityAt: NOW, ...extra });
const FOLDERS = [folder("a", "alpha"), folder("b", "beta"), folder("c", "gamma"), { id: "none", kind: "none", name: "No folder", current: false, count: 1, lastActivityAt: 0 } as SessionFolder];
const LIST = [conv("a1", "a", 10), conv("b1", "b", 20), conv("c1", "c", 30), conv("n1", "none", 40)];
const keys = (list: ConversationSummary[], ctx: object = {}, prefs: Partial<typeof DEFAULT_SIDEBAR_PREFS> = {}) => buildGroups(list, new Set(), { ...DEFAULT_SIDEBAR_PREFS, ...prefs }, NOW, { folders: FOLDERS, ...ctx }).map(g => g.key);

describe("folder group order", () => {
  it("defaults to recency, and a manual order wins over it and over sorting by name", () => {
    expect(keys(LIST)).toEqual(["folder:a", "folder:b", "folder:c", "folder:none"]);
    expect(keys(LIST, { manualOrder: ["folder:c", "folder:a", "folder:b", "folder:none"] })).toEqual(["folder:c", "folder:a", "folder:b", "folder:none"]);
    expect(keys(LIST, { manualOrder: ["folder:none", "folder:c"] }, { sortBy: "name" })).toEqual(["folder:none", "folder:c", "folder:a", "folder:b"]);
  });
  it("folders the manual order does not list follow it, ids it lists but that have no sessions are skipped", () => {
    expect(keys(LIST, { manualOrder: ["folder:gone", "folder:b"] })).toEqual(["folder:b", "folder:a", "folder:c", "folder:none"]);
  });
  it("Pinned stays first whatever the manual order says", () => {
    const list = [...LIST, conv("p1", "c", 5, { pinnedAt: 7 })];
    expect(keys(list, { manualOrder: ["folder:none", "folder:pinned"] })[0]).toBe("pinned");
  });
});

describe("pinned order", () => {
  it("pinOrder ascending when both have one; a fresh pin (none) comes first, newest first", () => {
    const list = [
      conv("x", "a", 1, { pinnedAt: 1, pinOrder: 1 }), conv("y", "a", 2, { pinnedAt: 2, pinOrder: 0 }),
      conv("fresh1", "a", 3, { pinnedAt: 10 }), conv("fresh2", "a", 4, { pinnedAt: 20 }),
    ];
    const pinned = buildGroups(list, new Set(), DEFAULT_SIDEBAR_PREFS, NOW, { folders: FOLDERS })[0];
    expect(pinned.key).toBe("pinned");
    expect(pinned.items.map(c => c.id)).toEqual(["fresh2", "fresh1", "y", "x"]);
  });
  it("sorting by name stays alphabetical", () => {
    const list = [conv("b", "a", 1, { pinnedAt: 1, pinOrder: 0 }), conv("a", "a", 2, { pinnedAt: 2, pinOrder: 1 })];
    expect(buildGroups(list, new Set(), { ...DEFAULT_SIDEBAR_PREFS, sortBy: "name" }, NOW, { folders: FOLDERS })[0].items.map(c => c.id)).toEqual(["a", "b"]);
  });
  it("comparePinned is a consistent total order over mixed items", () => {
    const items = [conv("o2", "a", 1, { pinnedAt: 1, pinOrder: 2 }), conv("f", "a", 1, { pinnedAt: 5 }), conv("o1", "a", 1, { pinnedAt: 9, pinOrder: 1 })];
    expect([...items].sort(comparePinned).map(c => c.id)).toEqual(["f", "o1", "o2"]);
    expect([...items].reverse().sort(comparePinned).map(c => c.id)).toEqual(["f", "o1", "o2"]);
  });
});

describe("move helpers", () => {
  it("moveItem puts the item at the target index and ignores unknown ids", () => {
    expect(moveItem(["a", "b", "c", "d"], "d", 0)).toEqual(["d", "a", "b", "c"]);
    expect(moveItem(["a", "b", "c", "d"], "a", 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(["a", "b"], "a", 99)).toEqual(["b", "a"]);
    expect(moveItem(["a", "b"], "z", 0)).toEqual(["a", "b"]);
  });
  it("dropIndex counts without the dragged item", () => {
    const ids = ["a", "b", "c", "d"];
    expect(dropIndex(ids, "d", "a", "before")).toBe(0);
    expect(dropIndex(ids, "a", "c", "after")).toBe(2);
    expect(dropIndex(ids, "a", "b", "before")).toBe(0);
    expect(dropIndex(ids, "b", "zzz", "after")).toBe(3);
  });
  it("groupOrderAfterMove covers the displayed folder groups only, never Pinned", () => {
    const groups = buildGroups([...LIST, conv("p1", "c", 5, { pinnedAt: 7 })], new Set(), DEFAULT_SIDEBAR_PREFS, NOW, { folders: FOLDERS });
    expect(groups[0].key).toBe("pinned");
    expect(groupOrderAfterMove(groups, "folder:none", 0)).toEqual(["folder:none", "folder:c", "folder:a", "folder:b"]);
    expect(groupOrderAfterMove(groups, "folder:a", -5)).toEqual(["folder:a", "folder:c", "folder:b", "folder:none"]);
  });
  it("pinnedOrderAfterMove returns the full visible order", () => {
    const items = [conv("p1", "a", 1), conv("p2", "a", 1), conv("p3", "a", 1)];
    expect(pinnedOrderAfterMove(items, "p3", 0)).toEqual(["p3", "p1", "p2"]);
  });
  it("only the folder grouping with two or more folders can be reordered, and not when sorted by name for pins", () => {
    const groups = buildGroups(LIST, new Set(), DEFAULT_SIDEBAR_PREFS, NOW, { folders: FOLDERS });
    expect(canReorderGroups(groups, "folder")).toBe(true);
    expect(canReorderGroups(groups, "date")).toBe(false);
    expect(canReorderGroups(groups.slice(0, 1), "folder")).toBe(false);
    expect(canReorderPinned({ sortBy: "updated" })).toBe(true);
    expect(canReorderPinned({ sortBy: "name" })).toBe(false);
  });
});
