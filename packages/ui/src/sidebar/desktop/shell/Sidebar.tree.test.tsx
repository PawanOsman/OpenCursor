/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionFolder } from "@opencursor/core/shared/sessionFolders";
import type { ConversationSummary } from "../../types";
import { menuRow, openMenuPath } from "../menu/menuTestUtils";
import { Sidebar, sessionFolderOrder, type SidebarProps } from "./Sidebar";
import { DEFAULT_SIDEBAR_PREFS, type SidebarPrefs } from "./sidebarModel";

let root: Root, container: HTMLDivElement;
const NOW = Date.now();
const conv = (id: string, folderId: string, ago: number, extra: Partial<ConversationSummary> = {}): ConversationSummary => ({ id, title: `Task ${id}`, updatedAt: NOW - ago, folderId, ...extra });
const folder = (id: string, name: string, extra: Partial<SessionFolder> = {}): SessionFolder => ({ id, kind: "folder", path: `C:\\work\\${name}`, name, current: false, count: 1, lastActivityAt: 0, ...extra });
const FOLDERS = [folder("a", "alpha", { current: true }), folder("b", "beta")];
const LIST = [
  conv("p", "a", 50),
  conv("k1", "a", 40, { forkedFrom: "p" }),
  conv("k2", "a", 30, { forkedFrom: "k1" }),
  conv("b1", "b", 20),
];

function Harness(extra: Partial<SidebarProps> & { initial?: Partial<SidebarPrefs>; log?: SidebarPrefs[] }) {
  const [prefs, setPrefs] = React.useState<SidebarPrefs>({ ...DEFAULT_SIDEBAR_PREFS, ...extra.initial });
  extra.log?.push(prefs);
  return <Sidebar conversations={LIST} activeId="b1" runningIds={new Set()} prefs={prefs} setPrefs={setPrefs}
    onNew={vi.fn()} onSearch={vi.fn()} onCustomize={vi.fn()} onSettings={vi.fn()} onSelect={vi.fn()} onFork={vi.fn()} onPin={vi.fn()} onArchive={vi.fn()} onDelete={vi.fn()} onExport={vi.fn()}
    folders={FOLDERS} currentFolderId="a" {...extra} />;
}
const mount = (extra: Parameters<typeof Harness>[0] = {}) => act(() => root.render(<Harness {...extra} />));
const all = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)];
const titles = () => all(".dk-thread-title").map(el => el.textContent);
const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>("[role='menuitem'], [role='menuitemradio'], [role='menuitemcheckbox']")].find(el => el.textContent?.includes(label));

beforeEach(() => {
  sessionFolderOrder.current = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe("Sidebar pins", () => {
  it("shows a Pinned group first, with the folder as a label, and not again in its folder", () => {
    mount({ conversations: [conv("a1", "a", 10), conv("a2", "a", 20, { pinnedAt: NOW }), conv("b1", "b", 30)] });
    expect(all(".dk-group").map(g => g.getAttribute("aria-label"))).toEqual(["Pinned", "alpha", "beta"]);
    const pinned = all(".dk-group")[0];
    expect([...pinned.querySelectorAll(".dk-thread-title")].map(e => e.textContent)).toEqual(["Task a2"]);
    expect(pinned.querySelector(".dk-thread-chip")?.textContent).toBe("alpha");
    expect(titles().filter(t => t === "Task a2")).toHaveLength(1);
  });

  it("pins and unpins from the hover button and from the menu", () => {
    const onPin = vi.fn();
    mount({ onPin, conversations: [conv("a1", "a", 10, { pinnedAt: NOW }), conv("b1", "b", 30)] });
    const buttons = all(".dk-thread-pin");
    expect(buttons.map(b => b.getAttribute("aria-label"))).toEqual(["Unpin Task a1", "Pin Task b1"]);
    act(() => buttons[1].click());
    expect(onPin).toHaveBeenLastCalledWith("b1", true);
    act(() => buttons[0].click());
    expect(onPin).toHaveBeenLastCalledWith("a1", false);
    act(() => all(".dk-thread-more")[1].click());
    act(() => menuItem("Pin")!.click());
    expect(onPin).toHaveBeenLastCalledWith("b1", true);
  });

  it("collapses the Pinned group and remembers it", () => {
    const log: SidebarPrefs[] = [];
    mount({ log, conversations: [conv("a1", "a", 10, { pinnedAt: NOW })] });
    act(() => all(".dk-group-label")[0].click());
    expect(log[log.length - 1].collapsed).toContain("pinned");
    expect(titles()).toEqual([]);
  });

  it("moves old per-window pins into the sessions once", () => {
    const onPin = vi.fn();
    const log: SidebarPrefs[] = [];
    mount({ onPin, log, initial: { pins: ["a1", "gone"] }, conversations: [conv("a1", "a", 10), conv("b1", "b", 30)] });
    expect(onPin).toHaveBeenCalledTimes(1);
    expect(onPin).toHaveBeenCalledWith("a1", true);
    expect(log[log.length - 1].pins).toEqual(["gone"]);
  });
});

describe("Sidebar group order", () => {
  it("does not reorder groups when the active session or the activity changes", () => {
    const list = [conv("a1", "a", 50), conv("b1", "b", 20)];
    mount({ conversations: list, activeId: "a1" });
    expect(all(".dk-folder-title").map(e => e.textContent)).toEqual(["beta", "alpha"]);
    // The current folder is alpha, but it does not float up; chatting in it does not either.
    mount({ conversations: [conv("a1", "a", 0), list[1]], activeId: "a1" });
    expect(all(".dk-folder-title").map(e => e.textContent)).toEqual(["beta", "alpha"]);
    mount({ conversations: [conv("a1", "a", 0), list[1]], activeId: "b1", currentFolderId: "b", folders: [folder("a", "alpha"), folder("b", "beta", { current: true })] });
    expect(all(".dk-folder-title").map(e => e.textContent)).toEqual(["beta", "alpha"]);
    expect(all(".dk-folder-head.current .dk-folder-title").map(e => e.textContent)).toEqual(["beta"]);
  });

  it("keeps the order when the sidebar is hidden and shown again", () => {
    const list = [conv("a1", "a", 50), conv("b1", "b", 20)];
    mount({ conversations: list });
    expect(all(".dk-folder-title").map(e => e.textContent)).toEqual(["beta", "alpha"]);
    mount({ conversations: [conv("a1", "a", 0), list[1]] });
    act(() => root.unmount());
    root = createRoot(container);
    mount({ conversations: [conv("a1", "a", 0), list[1]] });
    expect(all(".dk-folder-title").map(e => e.textContent)).toEqual(["beta", "alpha"]);
  });
});

describe("Sidebar fork tree", () => {
  it("nests forks under their parent with a count on the parent", () => {
    mount();
    expect(all(".dk-group").map(g => g.getAttribute("aria-label"))).toEqual(["beta", "alpha"]);
    const wraps = all(".dk-group[aria-label='alpha'] .dk-thread-wrap");
    expect(wraps.map(w => w.getAttribute("data-depth"))).toEqual([null, "1", "2"]);
    expect(wraps[0].querySelector(".dk-thread-kids")?.textContent).toBe("1");
    expect(wraps[1].classList.contains("is-fork")).toBe(true);
    expect(all(".dk-group[aria-label='alpha'] .dk-group-count")[0].textContent).toBe("3");
  });

  it("hides the forks of a collapsed parent and rolls their running state up to it", () => {
    const log: SidebarPrefs[] = [];
    mount({ log, runningIds: new Set(["k2"]), initial: { collapsedForks: ["p"] } });
    const wraps = all(".dk-group[aria-label='alpha'] .dk-thread-wrap");
    expect(wraps).toHaveLength(1);
    expect(wraps[0].querySelector(".status-spinner")).toBeTruthy();
  });

  it("toggles from the count and from the menu, persisting collapsedForks", () => {
    const log: SidebarPrefs[] = [];
    mount({ log });
    act(() => all(".dk-thread-kids")[0].click());
    expect(log[log.length - 1].collapsedForks).toEqual(["p"]);
    expect(all(".dk-group[aria-label='alpha'] .dk-thread-wrap")).toHaveLength(1);
    act(() => all(".dk-group[aria-label='alpha'] .dk-thread-more")[0].click());
    act(() => menuItem("Show forks")!.click());
    expect(log[log.length - 1].collapsedForks).toEqual([]);
  });

  it("reveals the open session by expanding its collapsed parents", () => {
    const log: SidebarPrefs[] = [];
    mount({ log, activeId: "k2", initial: { collapsedForks: ["p", "k1"] } });
    expect(log[log.length - 1].collapsedForks).toEqual([]);
    expect(all(".dk-group[aria-label='alpha'] .dk-thread-wrap")).toHaveLength(3);
  });

  it("offers Forks: nested / separate in the filter menu and lists forks flat when separate", () => {
    const log: SidebarPrefs[] = [];
    mount({ log });
    act(() => container.querySelector<HTMLElement>("[aria-label='Filter and sort']")!.click());
    openMenuPath(["Forks"]);
    expect(menuRow("Nested under parent")?.getAttribute("aria-checked")).toBe("true");
    act(() => menuRow("As separate chats")!.click());
    expect(log[log.length - 1].forks).toBe("separate");
    expect(all(".dk-thread-wrap.is-fork")).toHaveLength(0);
    expect(all(".dk-thread-kids")).toHaveLength(0);
    expect(all(".dk-group[aria-label='alpha'] .dk-thread-wrap")).toHaveLength(3);
  });
});

describe("Sidebar session menu submenus", () => {
  it("exports through an Export submenu with the chosen format", () => {
    const onExport = vi.fn();
    mount({ onExport });
    act(() => all(".dk-thread-more")[0].click());
    openMenuPath(["Export", "Markdown (.md)"]);
    expect(onExport).toHaveBeenCalledWith(expect.any(String), "markdown");
    act(() => all(".dk-thread-more")[0].click());
    openMenuPath(["Export", "JSON (.json)"]);
    expect(onExport).toHaveBeenLastCalledWith(expect.any(String), "json");
  });

  it("shows the current Group by / Forks / Sort by value as a hint on the filter submenu rows", () => {
    mount();
    act(() => container.querySelector<HTMLElement>("[aria-label='Filter and sort']")!.click());
    const hints = [...document.querySelectorAll(".dk-menu [aria-haspopup='menu']")].map(row => [row.querySelector(".dk-menu-text")?.textContent, row.querySelector(".dk-menu-hint")?.textContent]);
    expect(hints).toEqual([["Group by", "Folder"], ["Forks", "Nested under parent"], ["Sort by", "Last updated"]]);
  });
});
