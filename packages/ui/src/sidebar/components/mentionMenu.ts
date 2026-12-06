/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure helpers of the composer's @ menu. The menu is rendered from ONE flattened entry list so keyboard navigation and
// the DOM can never drift apart: headers and dividers are entries too, but only "item" and "cat" entries are selectable.

import type { MentionCategory, MentionItem } from "../types";

export interface CategoryLike { id: MentionCategory; label: string; aliases?: string[] }

export type MenuEntry<C extends CategoryLike = CategoryLike> =
  | { kind: "head"; label: string }
  | { kind: "divider" }
  | { kind: "item"; item: MentionItem; index: number }
  | { kind: "cat"; cat: C; index: number };

/** Typed prefixes that jump straight into a category: `@skill:pdf`. */
const PREFIXES: Record<string, MentionCategory> = {
  skill: "skills", skills: "skills",
  plugin: "plugins", plugins: "plugins",
  mcp: "mcp", server: "mcp",
};

export function parseMentionPrefix(fragment: string): { cat: MentionCategory; rest: string } | null {
  const match = /^([a-z]+):([\s\S]*)$/i.exec(fragment);
  if (!match) return null;
  const cat = PREFIXES[match[1].toLowerCase()];
  return cat ? { cat, rest: match[2] } : null;
}

/** Categories whose label (or alias) contains the typed fragment. */
export function filterCategories<C extends CategoryLike>(cats: readonly C[], query: string): C[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...cats];
  return cats.filter((cat) => cat.label.toLowerCase().includes(q) || (cat.aliases ?? []).some((alias) => alias.includes(q)));
}

const QUICK_GROUPS: { title: string; kinds: string[] }[] = [
  { title: "Files", kinds: ["file", "folder", "code"] },
  { title: "Skills", kinds: ["skill"] },
  { title: "Plugins", kinds: ["plugin"] },
  { title: "MCP servers", kinds: ["mcp"] },
];

/** Total quick items at the top level (3 files + 2 each of skills, plugins and MCP servers). */
export const QUICK_TOTAL = 9;

export function groupQuickItems(items: MentionItem[]): { title: string; items: MentionItem[] }[] {
  const groups = QUICK_GROUPS.map((group) => ({ title: group.title, items: items.filter((item) => group.kinds.includes(item.kind)) }));
  // Anything outside the known groups (never expected) stays visible under Files.
  const known = new Set(QUICK_GROUPS.flatMap((group) => group.kinds));
  groups[0].items.push(...items.filter((item) => !known.has(item.kind)));
  return groups.filter((group) => group.items.length > 0);
}

export interface MenuInput<C extends CategoryLike> {
  /** Drilled-into category, or null at the top level. */
  category: MentionCategory | null;
  items: MentionItem[];
  /** The typed text after "@" (without a category prefix). */
  query: string;
  categories: readonly C[];
  categoryLabel?: string;
}

export function buildMenuEntries<C extends CategoryLike>({ category, items, query, categories, categoryLabel }: MenuInput<C>): MenuEntry<C>[] {
  const entries: MenuEntry<C>[] = [];
  if (category !== null) {
    entries.push({ kind: "head", label: categoryLabel ?? category });
    items.forEach((item, index) => entries.push({ kind: "item", item, index }));
    return entries;
  }
  let index = 0;
  if (query.trim()) {
    // Grouped quick results under non-selectable headers.
    let remaining = QUICK_TOTAL;
    for (const group of groupQuickItems(items)) {
      if (remaining <= 0) break;
      entries.push({ kind: "head", label: group.title });
      for (const item of group.items.slice(0, remaining)) { entries.push({ kind: "item", item, index: index++ }); remaining--; }
    }
  } else {
    // A bare "@": up to 3 recent files, no headers.
    for (const item of items.slice(0, 3)) entries.push({ kind: "item", item, index: index++ });
  }
  const cats = filterCategories(categories, query);
  if (index > 0 && cats.length > 0) entries.push({ kind: "divider" });
  for (const cat of cats) entries.push({ kind: "cat", cat, index: index++ });
  return entries;
}

export const selectableEntries = <C extends CategoryLike>(entries: MenuEntry<C>[]) =>
  entries.filter((entry): entry is Extract<MenuEntry<C>, { kind: "item" | "cat" }> => entry.kind === "item" || entry.kind === "cat");
