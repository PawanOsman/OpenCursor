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
import { Sidebar, sessionFolderOrder, type SidebarProps } from "./Sidebar";
import { DEFAULT_SIDEBAR_PREFS, type SidebarPrefs } from "./sidebarModel";

let root: Root, container: HTMLDivElement;
const NOW = Date.now();
const conv = (id: string, folderId: string, ago: number, extra: Partial<ConversationSummary> = {}): ConversationSummary => ({ id, title: `Task ${id}`, updatedAt: NOW - ago, folderId, ...extra });
const folder = (id: string, name: string, extra: Partial<SessionFolder> = {}): SessionFolder => ({ id, kind: "folder", path: `C:\\work\\${name}`, name, current: false, count: 1, lastActivityAt: NOW, ...extra });
const FOLDERS: SessionFolder[] = [folder("a", "alpha", { current: true }), folder("b", "beta"), { id: "none", kind: "none", name: "No folder", current: false, count: 1, lastActivityAt: 0 }];
const LIST = [
  conv("a1", "a", 10), conv("b1", "b", 30), conv("n1", "none", 40),
  conv("p1", "a", 100, { pinnedAt: NOW - 3000 }), conv("p2", "b", 110, { pinnedAt: NOW - 2000 }), conv("p3", "a", 120, { pinnedAt: NOW - 1000 }),
];

function Harness(extra: Partial<SidebarProps> & { initial?: Partial<SidebarPrefs> }) {
  const [prefs, setPrefs] = React.useState<SidebarPrefs>({ ...DEFAULT_SIDEBAR_PREFS, ...extra.initial });
  return <Sidebar conversations={LIST} activeId="a1" runningIds={new Set()} prefs={prefs} setPrefs={setPrefs}
    onNew={vi.fn()} onSearch={vi.fn()} onCustomize={vi.fn()} onSettings={vi.fn()} onSelect={vi.fn()} onFork={vi.fn()} onPin={vi.fn()} onArchive={vi.fn()} onDelete={vi.fn()} onExport={vi.fn()}
    folders={FOLDERS} currentFolderId="a" {...extra} />;
}
const mount = (extra: Parameters<typeof Harness>[0] = {}) => act(() => root.render(<Harness {...extra} />));
const all = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)];
const rows = () => all(".dk-group[aria-label=\"Pinned\"] .dk-thread-wrap");
const row = (id: string) => all(".dk-thread-wrap").find(el => el.querySelector(".dk-thread-title")?.textContent === `Task ${id}`)!;
const section = (label: string) => all("section.dk-group").find(el => el.getAttribute("aria-label") === label)!;
const live = () => container.querySelector(".dk-sr-live")?.textContent;
const titles = (els: HTMLElement[]) => els.map(el => el.querySelector(".dk-thread-title")?.textContent);
const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>("[role=\"menuitem\"]")].find(el => el.textContent?.includes(label));
const isDisabled = (el: HTMLElement | undefined) => !!el && (el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true");

/** A minimal DataTransfer and geometry: jsdom has neither. */
function fire(type: string, el: Element, y = 0) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as Event & { dataTransfer?: unknown; clientY?: number };
  event.dataTransfer = { setData: vi.fn(), getData: vi.fn(), effectAllowed: "", dropEffect: "" };
  event.clientY = y;
  act(() => { el.dispatchEvent(event); });
  return event;
}
function place(el: HTMLElement, top: number, height: number) { el.getBoundingClientRect = () => ({ top, height, bottom: top + height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) }); }

beforeEach(() => {
  sessionFolderOrder.current = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe("pinned chats", () => {
  it("fresh pins show newest first", () => {
    mount({ onReorderPinned: vi.fn() });
    expect(titles(rows())).toEqual(["Task p3", "Task p2", "Task p1"]);
  });

  it("dragging a pinned row before another posts the complete new order, with a drop indicator while hovering", () => {
    const onReorderPinned = vi.fn();
    mount({ onReorderPinned });
    place(row("p3"), 100, 40); place(row("p2"), 140, 40); place(row("p1"), 180, 40);
    fire("dragstart", row("p1"));
    // The rows slide while previewing; the slot is decided from where they were when the drag began.
    place(row("p3"), 140, 40);
    const over = fire("dragover", row("p3"), 105);
    expect(over.defaultPrevented).toBe(true);
    expect(row("p3").classList.contains("dk-drop-before")).toBe(true);
    fire("drop", row("p3"), 105);
    expect(onReorderPinned).toHaveBeenCalledWith(["p1", "p3", "p2"]);
    expect(live()).toBe("Task p1 moved to position 1 of 3");
    expect(row("p3").classList.contains("dk-drop-before")).toBe(false);
  });

  it("dropping after the last row moves to the end, and dropping on itself does nothing", () => {
    const onReorderPinned = vi.fn();
    mount({ onReorderPinned });
    fire("dragstart", row("p3"));
    place(row("p1"), 100, 40);
    fire("dragover", row("p1"), 135);
    expect(row("p1").classList.contains("dk-drop-after")).toBe(true);
    fire("drop", row("p1"), 135);
    expect(onReorderPinned).toHaveBeenCalledWith(["p2", "p1", "p3"]);
    onReorderPinned.mockClear();
    fire("dragstart", row("p2"));
    const self = fire("dragover", row("p2"), 5);
    expect(self.defaultPrevented).toBe(true);
    fire("drop", row("p2"), 5);
    expect(onReorderPinned).not.toHaveBeenCalled();
  });

  it("a drop on the dragged row itself commits the previewed slot", () => {
    const onReorderPinned = vi.fn();
    mount({ onReorderPinned });
    fire("dragstart", row("p1"));
    place(row("p3"), 100, 40);
    fire("dragover", row("p3"), 105);
    // The neighbours slid, so the pointer now sits over the dragged row: it must still accept and keep the preview.
    expect(fire("dragover", row("p1"), 105).defaultPrevented).toBe(true);
    expect(row("p3").classList.contains("dk-drop-before")).toBe(true);
    fire("drop", row("p1"), 105);
    expect(onReorderPinned).toHaveBeenCalledWith(["p1", "p3", "p2"]);
  });

  it("lifts the dragged row only after the drag image is taken", () => {
    vi.useFakeTimers();
    try {
      mount({ onReorderPinned: vi.fn() });
      fire("dragstart", row("p1"));
      expect(row("p1").classList.contains("is-dragging")).toBe(false);
      act(() => { vi.advanceTimersByTime(5); });
      expect(row("p1").classList.contains("is-dragging")).toBe(true);
      fire("dragend", row("p1"));
      expect(row("p1").classList.contains("is-dragging")).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it("a drag that ends without a drop announces the cancel and changes nothing", () => {
    const onReorderPinned = vi.fn();
    mount({ onReorderPinned });
    fire("dragstart", row("p3"));
    expect(live()).toBe("Picked up Task p3");
    fire("dragend", row("p3"));
    expect(live()).toBe("Cancelled");
    expect(onReorderPinned).not.toHaveBeenCalled();
  });

  it("unpinned rows are not draggable and cannot be dropped into Pinned", () => {
    const onReorderPinned = vi.fn();
    mount({ onReorderPinned });
    expect(row("a1").getAttribute("draggable")).toBeNull();
    expect(row("p1").getAttribute("draggable")).toBe("true");
    fire("dragstart", row("a1"));
    place(row("p1"), 100, 40);
    expect(fire("dragover", row("p1"), 105).defaultPrevented).toBe(false);
    fire("drop", row("p1"), 105);
    expect(onReorderPinned).not.toHaveBeenCalled();
  });

  it("Alt+Arrow moves a pinned row; the ends do not move", () => {
    const onReorderPinned = vi.fn();
    mount({ onReorderPinned });
    const key = (id: string, k: string) => { const event = new KeyboardEvent("keydown", { key: k, altKey: true, bubbles: true, cancelable: true }); act(() => { row(id).dispatchEvent(event); }); };
    key("p3", "ArrowUp");
    expect(onReorderPinned).not.toHaveBeenCalled();
    key("p3", "ArrowDown");
    expect(onReorderPinned).toHaveBeenLastCalledWith(["p2", "p3", "p1"]);
    expect(live()).toBe("Task p3 moved to position 2 of 3");
  });

  it("the row menu has Move up / Move down, disabled at the ends", () => {
    const onReorderPinned = vi.fn();
    mount({ onReorderPinned });
    act(() => row("p3").querySelector<HTMLElement>(".dk-thread-more")!.click());
    expect(isDisabled(menuItem("Move up"))).toBe(true);
    act(() => menuItem("Move down")!.click());
    expect(onReorderPinned).toHaveBeenCalledWith(["p2", "p3", "p1"]);
  });

  it("nothing is draggable without a handler or when sorted by name", () => {
    mount();
    expect(row("p1").getAttribute("draggable")).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    mount({ onReorderPinned: vi.fn(), initial: { sortBy: "name" } });
    expect(row("p1").getAttribute("draggable")).toBeNull();
  });
});

describe("folder groups", () => {
  const head = (label: string) => section(label).querySelector<HTMLElement>(".dk-folder-head")!;

  it("dragging a folder before another posts the whole folder order and never mentions Pinned", () => {
    const onSetGroupOrder = vi.fn();
    mount({ onSetGroupOrder });
    expect(all("section.dk-group").map(el => el.getAttribute("aria-label"))).toEqual(["Pinned", "alpha", "beta", "No folder"]);
    place(head("alpha"), 100, 30);
    fire("dragstart", head("No folder"));
    const over = fire("dragover", section("alpha"), 105);
    expect(over.defaultPrevented).toBe(true);
    expect(section("alpha").classList.contains("dk-drop-before")).toBe(true);
    fire("drop", section("alpha"), 105);
    expect(onSetGroupOrder).toHaveBeenCalledWith(["folder:none", "folder:a", "folder:b"]);
  });

  it("the Pinned group is not a drop target, and nothing can land above it", () => {
    const onSetGroupOrder = vi.fn();
    mount({ onSetGroupOrder });
    fire("dragstart", head("beta"));
    place(section("Pinned"), 0, 60);
    expect(fire("dragover", section("Pinned"), 5).defaultPrevented).toBe(false);
    fire("drop", section("Pinned"), 5);
    expect(onSetGroupOrder).not.toHaveBeenCalled();
    expect(section("Pinned").querySelector(".dk-folder-head")).toBeNull();
    expect(section("Pinned").getAttribute("draggable")).toBeNull();
  });

  it("a manual order from the host wins over recency", () => {
    mount({ groupOrder: ["folder:none", "folder:b", "folder:a"], onSetGroupOrder: vi.fn() });
    expect(all("section.dk-group").map(el => el.getAttribute("aria-label"))).toEqual(["Pinned", "No folder", "beta", "alpha"]);
  });

  it("Alt+Arrow on a header and the header menu move a folder; Reset order appears once a manual order exists", () => {
    const onSetGroupOrder = vi.fn();
    mount({ onSetGroupOrder, groupOrder: ["folder:a", "folder:b", "folder:none"] });
    const event = new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true, cancelable: true });
    act(() => { head("alpha").dispatchEvent(event); });
    expect(onSetGroupOrder).toHaveBeenLastCalledWith(["folder:b", "folder:a", "folder:none"]);
    act(() => head("beta").querySelector<HTMLElement>(".dk-folder-more")!.click());
    expect(menuItem("Move down")).toBeTruthy();
    act(() => menuItem("Reset folder order")!.click());
    expect(onSetGroupOrder).toHaveBeenLastCalledWith([]);
  });

  it("other groupings are not reorderable", () => {
    mount({ onSetGroupOrder: vi.fn(), initial: { groupBy: "date" } });
    expect(all("section.dk-group").every(el => !el.querySelector(".dk-folder-head"))).toBe(true);
    expect(all(".dk-group-label").every(el => el.getAttribute("draggable") === null)).toBe(true);
  });

  it("exposes the keyboard hint and the live region for assistive technology", () => {
    mount({ onSetGroupOrder: vi.fn() });
    expect(head("alpha").getAttribute("aria-roledescription")).toBe("draggable");
    const hint = document.getElementById(head("alpha").getAttribute("aria-describedby")!);
    expect(hint?.textContent).toContain("Alt+Up");
    expect(container.querySelector(".dk-sr-live")?.getAttribute("aria-live")).toBe("polite");
  });
});
