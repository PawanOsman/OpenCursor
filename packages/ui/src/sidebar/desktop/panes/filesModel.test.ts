/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import type { FsEntry } from "../../../shared/desktopApi";
import { ancestorsOf, closeTab, flattenTree, NO_TABS, openTab, type DirState } from "./filesModel";

const dir = (path: string): FsEntry => ({ name: path.split("/").pop()!, path, dir: true, size: 0 });
const file = (path: string): FsEntry => ({ name: path.split("/").pop()!, path, dir: false, size: 10 });
const ready = (entries: FsEntry[], truncated = false): DirState => ({ entries, truncated, status: "ready" });

describe("flattenTree", () => {
  it("lists only expanded folders and marks loading, empty and truncated states", () => {
    const dirs: Record<string, DirState> = {
      "": ready([dir("src"), dir("empty"), dir("later"), file("a.txt")], true),
      src: ready([file("src/x.ts")]),
      empty: ready([]),
    };
    const rows = flattenTree(dirs, new Set(["src", "empty", "later"]));
    expect(rows.map(r => r.kind === "entry" ? `${r.depth}:${r.entry.path}` : `${r.depth}:${r.kind}`)).toEqual([
      "0:src", "1:src/x.ts", "0:empty", "1:empty", "0:later", "1:loading", "0:a.txt", "0:more",
    ]);
    expect(rows.find(r => r.kind === "entry" && r.entry.path === "src")).toMatchObject({ expanded: true });
  });

  it("shows loading for the root and errors for a failed folder", () => {
    expect(flattenTree({}, new Set())).toEqual([{ kind: "loading", id: "loading:", depth: 0, dir: "" }]);
    const failed: DirState = { entries: [], truncated: false, status: "error", error: "No access" };
    expect(flattenTree({ "": failed }, new Set())[0]).toMatchObject({ kind: "error", text: "No access" });
  });

  it("never expands links that leave the folder", () => {
    const link: FsEntry = { ...dir("out"), link: true, outside: true };
    const rows = flattenTree({ "": ready([link]), out: ready([file("out/secret")]) }, new Set(["out"]));
    expect(rows).toHaveLength(1);
  });

  it("computes the folders to list for a deep file", () => {
    expect(ancestorsOf("a/b/c.ts")).toEqual(["", "a", "a/b"]);
    expect(ancestorsOf("c.ts")).toEqual([""]);
  });
});

describe("tabs", () => {
  it("replaces the preview tab until a tab is pinned", () => {
    let s = openTab(NO_TABS, "a.ts");
    s = openTab(s, "b.ts");
    expect(s.tabs).toEqual([{ path: "b.ts", pinned: false }]);
    s = openTab(s, "b.ts", true);
    s = openTab(s, "c.ts");
    expect(s.tabs).toEqual([{ path: "b.ts", pinned: true }, { path: "c.ts", pinned: false }]);
    expect(s.active).toBe("c.ts");
    s = openTab(s, "d.ts", true);
    expect(s.tabs.map(t => t.path)).toEqual(["b.ts", "c.ts", "d.ts"]);
  });

  it("activates a neighbour when the active tab closes", () => {
    let s = openTab(openTab(openTab(NO_TABS, "a", true), "b", true), "c", true);
    s = closeTab(s, "c");
    expect(s.active).toBe("b");
    s = closeTab(s, "a");
    expect(s).toEqual({ tabs: [{ path: "b", pinned: true }], active: "b" });
    expect(closeTab(s, "b")).toEqual(NO_TABS);
    expect(closeTab(s, "zzz")).toBe(s);
  });
});
