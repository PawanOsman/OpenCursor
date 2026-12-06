/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Test-only helpers for hierarchical menus (jsdom): find a row across all open levels and walk a path of submenus.
import { act } from "react";

const ROW = "[role='menuitem'], [role='menuitemradio'], [role='menuitemcheckbox']";

/** Text of a row without its hint, shortcut or chevron (the first `.dk-menu-text`). */
export const rowLabel = (row: Element) => row.querySelector(".dk-menu-text")?.textContent ?? row.textContent ?? "";

/** The row labelled `label` in the deepest open menu that has one. */
export function menuRow(label: string): HTMLElement | undefined {
  const menus = [...document.querySelectorAll<HTMLElement>(".dk-menu")].reverse();
  for (const menu of menus) {
    const hit = [...menu.querySelectorAll<HTMLElement>(ROW)].find(row => rowLabel(row) === label);
    if (hit) return hit;
  }
  return undefined;
}

/** Clicks through `labels` (submenus open on click, so no hover timers are needed); the last label is activated too. */
export function openMenuPath(labels: string[]): HTMLElement {
  let row: HTMLElement | undefined;
  for (const label of labels) {
    row = menuRow(label);
    if (!row) throw new Error(`menu row "${label}" not found (open: ${[...document.querySelectorAll(".dk-menu")].map(m => m.getAttribute("aria-label") ?? m.getAttribute("aria-labelledby")).join(" > ")})`);
    const target = row;
    act(() => { target.click(); });
  }
  return row!;
}

/** Opens every submenu of `labels` but does not click the last row (it is returned for assertions). */
export function openMenuParents(labels: string[]): HTMLElement | undefined {
  for (const label of labels.slice(0, -1)) openMenuPath([label]);
  return menuRow(labels[labels.length - 1]);
}
