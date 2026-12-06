/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import type { MentionKind as CoreMentionKind } from "@opencursor/core/context/mentions";
import { QUICK_TOTAL, buildMenuEntries, filterCategories, groupQuickItems, parseMentionPrefix, selectableEntries } from "./mentionMenu";
import type { MentionCategory, MentionItem, MentionKind } from "../types";

// The kind list is duplicated in the host and the webview; this fails to compile if the two drift apart.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const kindsMatch: Same<CoreMentionKind, MentionKind> = true;

const cats = [
  { id: "files" as MentionCategory, label: "Files & Folders", aliases: ["file", "folder"] },
  { id: "skills" as MentionCategory, label: "Skills", aliases: ["skill"] },
  { id: "mcp" as MentionCategory, label: "MCP Servers", aliases: ["mcp", "server"] },
];
const item = (kind: MentionKind, name: string): MentionItem => ({ kind, name, path: name });

describe("typed prefixes", () => {
  it("recognises skill:, plugin: and mcp: (any case) and returns the rest as the query", () => {
    expect(parseMentionPrefix("skill:pdf")).toEqual({ cat: "skills", rest: "pdf" });
    expect(parseMentionPrefix("PLUGIN:Acme Tools")).toEqual({ cat: "plugins", rest: "Acme Tools" });
    expect(parseMentionPrefix("mcp:")).toEqual({ cat: "mcp", rest: "" });
    expect(parseMentionPrefix("server:git")).toEqual({ cat: "mcp", rest: "git" });
  });
  it("ignores text that merely looks like one", () => {
    for (const text of ["skill", "pdf", "src/a:b", "file:x", "http://x", ""]) expect(parseMentionPrefix(text)).toBeNull();
  });
});

describe("category filtering", () => {
  it("keeps all rows for an empty query and matches labels and aliases otherwise", () => {
    expect(filterCategories(cats, "")).toHaveLength(3);
    expect(filterCategories(cats, "serv").map((c) => c.id)).toEqual(["mcp"]);
    expect(filterCategories(cats, "skill").map((c) => c.id)).toEqual(["skills"]);
    expect(filterCategories(cats, "FOLD").map((c) => c.id)).toEqual(["files"]);
    expect(filterCategories(cats, "nothing")).toEqual([]);
  });
});

describe("grouped quick results", () => {
  it("orders groups Files, Skills, Plugins, MCP servers and drops empty ones", () => {
    const groups = groupQuickItems([item("mcp", "m"), item("skill", "s"), item("file", "f"), item("folder", "d")]);
    expect(groups.map((g) => [g.title, g.items.map((i) => i.name)])).toEqual([["Files", ["f", "d"]], ["Skills", ["s"]], ["MCP servers", ["m"]]]);
  });
});

describe("menu entries", () => {
  it("numbers only selectable rows; headers and dividers carry no index", () => {
    const entries = buildMenuEntries({ category: null, items: [item("file", "f"), item("skill", "s"), item("mcp", "m")], query: "x", categories: cats });
    // No category matches "x", so there is no divider either.
    expect(entries.map((e) => e.kind)).toEqual(["head", "item", "head", "item", "head", "item"]);
    const selectable = selectableEntries(entries);
    expect(selectable.map((e) => e.index)).toEqual(selectable.map((_, n) => n));
    expect(entries.filter((e) => e.kind === "head" || e.kind === "divider").every((e) => !("index" in e))).toBe(true);
  });

  it("shows plain recent files without headers for a bare @, then every category", () => {
    const entries = buildMenuEntries({ category: null, items: [item("file", "a"), item("file", "b"), item("file", "c"), item("file", "d")], query: "", categories: cats });
    expect(entries.some((e) => e.kind === "head")).toBe(false);
    expect(selectableEntries(entries).map((e) => (e.kind === "item" ? e.item.name : e.cat.id))).toEqual(["a", "b", "c", "files", "skills", "mcp"]);
  });

  it("caps the quick results at nine", () => {
    const many = Array.from({ length: 20 }, (_, i) => item("skill", `s${i}`));
    const entries = buildMenuEntries({ category: null, items: many, query: "s", categories: [] });
    expect(entries.filter((e) => e.kind === "item")).toHaveLength(QUICK_TOTAL);
  });

  it("inside a category: one header and the items in host order", () => {
    const entries = buildMenuEntries({ category: "skills", items: [item("skill", "b"), item("skill", "a")], query: "", categories: cats, categoryLabel: "Skills" });
    expect(entries).toEqual([{ kind: "head", label: "Skills" }, { kind: "item", item: item("skill", "b"), index: 0 }, { kind: "item", item: item("skill", "a"), index: 1 }]);
  });
});

it("keeps the host and webview mention kinds identical", () => {
  expect(kindsMatch).toBe(true);
});
