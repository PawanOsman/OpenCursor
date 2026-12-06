/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionFolder } from "@opencursor/core/shared/sessionFolders";
import type { ConversationSummary } from "../../types";
import { storageKey } from "../storage";
import { buildGroups, DEFAULT_SIDEBAR_PREFS, effectiveGroupBy, folderLabels, isSidebarPrefs, loadInitialSidebarPrefs } from "./sidebarModel";

const NOW = new Date(2026, 5, 15, 12, 0, 0).getTime();
const HOUR = 3_600_000;
const conv = (id: string, folderId: string | undefined, ago: number, extra: Partial<ConversationSummary> = {}): ConversationSummary => ({ id, title: id, updatedAt: NOW - ago, folderId, ...extra });
const folder = (id: string, name: string, extra: Partial<SessionFolder> = {}): SessionFolder => ({ id, kind: "folder", path: `C:/work/${name}`, name, current: false, count: 1, lastActivityAt: 0, ...extra });
const prefs = { groupBy: "folder" as const, sortBy: "updated" as const, pins: [] as string[] };
const none: SessionFolder = { id: "none", kind: "none", name: "No folder", current: false, count: 1, lastActivityAt: 0 };

const folders = [folder("c:/work/a", "a", { current: true }), folder("c:/work/b", "b"), none, folder("unknown:k1", "Unknown folder", { kind: "unknown", path: undefined })];
const list = [
  conv("a1", "c:/work/a", 5 * HOUR),
  conv("a2", "c:/work/a", 2 * HOUR),
  conv("b1", "c:/work/b", HOUR),
  conv("n1", "none", 3 * HOUR),
  conv("u1", "unknown:k1", 10 * HOUR),
];

describe("buildGroups in folder mode", () => {
  it("orders folders by recency (the current one is marked, not moved), with unknown folders last", () => {
    const groups = buildGroups(list, new Set(), prefs, NOW, { folders, currentFolderId: "c:/work/a" });
    expect(groups.map(g => g.label)).toEqual(["b", "a", "No folder", "Unknown folder"]);
    expect(groups.map(g => g.key)).toEqual(["folder:c:/work/b", "folder:c:/work/a", "folder:none", "folder:unknown:k1"]);
    expect(groups[1].items.map(c => c.id)).toEqual(["a2", "a1"]);
    expect(groups[1].folder).toMatchObject({ current: true, path: "C:/work/a", missing: false });
    expect(groups[0].folder?.current).toBe(false);
    expect(groups[3].folder).toMatchObject({ kind: "unknown", missing: true });
  });

  it("orders folders by name when sorting by name (the current one is not special)", () => {
    const groups = buildGroups(list, new Set(), { ...prefs, sortBy: "name" }, NOW, { folders: [folder("c:/work/b", "b"), folder("c:/work/a", "a"), none], currentFolderId: "c:/work/b" });
    expect(groups.map(g => g.label)).toEqual(["a", "b", "No folder", "Unknown folder"]);
  });

  it("keeps an empty current folder, drops other empty folders and hides archived sessions", () => {
    const only = buildGroups([conv("b1", "c:/work/b", HOUR), conv("x", "c:/work/a", HOUR, { archivedAt: NOW })], new Set(), prefs, NOW, { folders, currentFolderId: "c:/work/a" });
    expect(only.map(g => [g.label, g.items.length])).toEqual([["b", 1], ["a", 0]]);
  });

  it("keeps pinned sessions in their own first group", () => {
    const groups = buildGroups(list, new Set(), { ...prefs, pins: ["b1"] }, NOW, { folders, currentFolderId: "c:/work/a" });
    expect(groups[0]).toMatchObject({ key: "pinned" });
    expect(groups[0].items.map(c => c.id)).toEqual(["b1"]);
    expect(groups.map(g => g.label)).toEqual(["Pinned", "a", "No folder", "Unknown folder"]);
  });

  it("flags a folder as running when any of its sessions runs, even a pinned one", () => {
    const groups = buildGroups(list, new Set(["b1"]), { ...prefs, pins: ["b1"] }, NOW, { folders: folders.slice(0, 3), currentFolderId: "c:/work/a" });
    expect(groups.find(g => g.folder?.folderId === "c:/work/b")).toBeUndefined();
    const all = buildGroups(list, new Set(["a1"]), prefs, NOW, { folders, currentFolderId: "c:/work/a" });
    expect(all.map(g => [g.label, g.folder?.running])).toEqual([["b", false], ["a", true], ["No folder", false], ["Unknown folder", false]]);
  });

  it("marks a deleted folder missing and files sessions of unlisted folders under an unknown group", () => {
    const groups = buildGroups([conv("b1", "c:/work/b", HOUR), conv("z", "c:/work/zz", HOUR), conv("legacy", undefined, HOUR)], new Set(),
      prefs, NOW, { folders: [folder("c:/work/b", "b", { exists: false })] });
    expect(groups.find(g => g.folder?.folderId === "c:/work/b")?.folder?.missing).toBe(true);
    expect(groups.filter(g => g.folder?.kind === "unknown").map(g => g.label)).toEqual(["Unknown folder", "Unknown folder"]);
  });

  it("disambiguates folders that share a base name", () => {
    const dup = [folder("c:/work/app", "app", { path: "C:/work/app" }), folder("c:/home/app", "app", { path: "C:/home/app" }), folder("c:/x/lib", "lib")];
    const labels = folderLabels(dup);
    expect(labels.get("c:/work/app")).toBe("app (work)");
    expect(labels.get("c:/home/app")).toBe("app (home)");
    expect(labels.get("c:/x/lib")).toBe("lib");
  });

  it("falls back to date buckets when the host sent no folders", () => {
    expect(effectiveGroupBy("folder", undefined)).toBe("date");
    expect(effectiveGroupBy("folder", [])).toBe("folder");
    const groups = buildGroups(list, new Set(), prefs, NOW);
    expect(groups.map(g => g.key)).toEqual(["today"]);
    expect(groups[0].folder).toBeUndefined();
  });

  it("leaves date, status and none grouping untouched when folders are present", () => {
    const ctx = { folders, currentFolderId: "c:/work/a" };
    expect(buildGroups(list, new Set(["a1"]), { ...prefs, groupBy: "status" }, NOW, ctx).map(g => g.key)).toEqual(["running", "idle"]);
    expect(buildGroups(list, new Set(), { ...prefs, groupBy: "none" }, NOW, ctx)[0].items).toHaveLength(5);
  });
});

describe("sidebar prefs v2", () => {
  beforeEach(() => { try { localStorage.clear(); } catch { /* ignore */ } });
  afterEach(() => { try { localStorage.clear(); } catch { /* ignore */ } });
  const seedOld = (groupBy: string) => localStorage.setItem(storageKey("sidebar"), JSON.stringify({ ...DEFAULT_SIDEBAR_PREFS, groupBy, width: 300 }));

  it("defaults to folder grouping and accepts every group-by value", () => {
    expect(DEFAULT_SIDEBAR_PREFS.groupBy).toBe("folder");
    for (const groupBy of ["folder", "date", "status", "none"]) expect(isSidebarPrefs({ ...DEFAULT_SIDEBAR_PREFS, groupBy })).toBe(true);
    expect(isSidebarPrefs({ ...DEFAULT_SIDEBAR_PREFS, groupBy: "week" })).toBe(false);
    expect(isSidebarPrefs({ ...DEFAULT_SIDEBAR_PREFS, collapsed: ["folder:" + "x".repeat(400)] })).toBe(true);
  });

  it("maps the old untouched default (date) to folder and keeps explicit choices", () => {
    seedOld("date");
    expect(loadInitialSidebarPrefs()).toMatchObject({ groupBy: "folder", width: 300 });
    seedOld("status");
    expect(loadInitialSidebarPrefs().groupBy).toBe("status");
    seedOld("none");
    expect(loadInitialSidebarPrefs().groupBy).toBe("none");
  });

  it("uses the defaults without any stored value or with a corrupt one", () => {
    expect(loadInitialSidebarPrefs()).toEqual(DEFAULT_SIDEBAR_PREFS);
    localStorage.setItem(storageKey("sidebar"), "{nope");
    expect(loadInitialSidebarPrefs()).toEqual(DEFAULT_SIDEBAR_PREFS);
  });
});
