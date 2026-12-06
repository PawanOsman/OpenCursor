/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import type { ConversationSummary } from "../../types";
import {
  buildGroups, clampSidebarWidth, dateBucket, DEFAULT_SIDEBAR_PREFS, formatAge, isSidebarPrefs, toggleCollapsed,
} from "./sidebarModel";

const NOW = new Date(2026, 5, 15, 12, 0, 0).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const conv = (id: string, title: string, ago: number, extra: Partial<ConversationSummary> = {}): ConversationSummary => ({ id, title, updatedAt: NOW - ago, ...extra });
const list = [
  conv("a", "Zeta", HOUR),
  conv("b", "alpha", DAY + HOUR),
  conv("c", "Beta", 3 * DAY),
  conv("d", "Gamma", 20 * DAY),
  conv("e", "Old", 90 * DAY),
  conv("f", "Archived", HOUR, { archivedAt: NOW }),
];
const prefs = { groupBy: "date" as const, sortBy: "updated" as const, pins: [] as string[] };

describe("sidebarModel", () => {
  it("groups by date, newest first, hides archived and empty groups", () => {
    const groups = buildGroups(list, new Set(), prefs, NOW);
    expect(groups.map(g => g.label)).toEqual(["Today", "Yesterday", "Previous 7 days", "Previous 30 days", "Older"]);
    expect(groups.flatMap(g => g.items.map(c => c.id))).toEqual(["a", "b", "c", "d", "e"]);
    expect(buildGroups([list[0]], new Set(), prefs, NOW).map(g => g.key)).toEqual(["today"]);
  });

  it("groups by status with running first", () => {
    const groups = buildGroups(list, new Set(["c"]), { ...prefs, groupBy: "status" }, NOW);
    expect(groups.map(g => [g.key, g.items.map(c => c.id)])).toEqual([["running", ["c"]], ["idle", ["a", "b", "d", "e"]]]);
  });

  it("supports a flat list sorted by name", () => {
    const groups = buildGroups(list, new Set(), { ...prefs, groupBy: "none", sortBy: "name" }, NOW);
    expect(groups).toHaveLength(1);
    expect(groups[0].items.map(c => c.title)).toEqual(["alpha", "Beta", "Gamma", "Old", "Zeta"]);
  });

  it("puts pinned conversations in their own first group", () => {
    const groups = buildGroups(list, new Set(), { ...prefs, pins: ["e", "gone"] }, NOW);
    expect(groups[0]).toMatchObject({ key: "pinned", label: "Pinned" });
    expect(groups[0].items.map(c => c.id)).toEqual(["e"]);
    expect(groups.flatMap(g => g.items).filter(c => c.id === "e")).toHaveLength(1);
  });

  it("formats compact ages and buckets", () => {
    expect(formatAge(NOW - 5_000, NOW)).toBe("now");
    expect(formatAge(NOW - 5 * 60_000, NOW)).toBe("5m");
    expect(formatAge(NOW - 3 * HOUR, NOW)).toBe("3h");
    expect(formatAge(NOW - 2 * DAY, NOW)).toBe("2d");
    expect(formatAge(NOW - 15 * DAY, NOW)).toBe("2w");
    expect(formatAge(NOW - 70 * DAY, NOW)).toBe("2mo");
    expect(formatAge(NOW - 800 * DAY, NOW)).toBe("2y");
    expect(dateBucket(NOW - 40 * DAY, NOW).key).toBe("older");
  });

  it("validates stored preferences and clamps the width", () => {
    expect(isSidebarPrefs(DEFAULT_SIDEBAR_PREFS)).toBe(true);
    expect(isSidebarPrefs({ ...DEFAULT_SIDEBAR_PREFS, groupBy: "folder" })).toBe(true);
    expect(isSidebarPrefs({ ...DEFAULT_SIDEBAR_PREFS, groupBy: "month" })).toBe(false);
    expect(isSidebarPrefs({ ...DEFAULT_SIDEBAR_PREFS, pins: [1] })).toBe(false);
    expect(isSidebarPrefs(null)).toBe(false);
    expect(clampSidebarWidth(10)).toBe(232);
    expect(clampSidebarWidth(9999)).toBe(420);
  });

  it("toggles collapsed groups", () => {
    expect(toggleCollapsed([], "today")).toEqual(["today"]);
    expect(toggleCollapsed(["today"], "today")).toEqual([]);
  });
});
