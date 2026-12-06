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
import type { DesktopApi } from "../../../shared/desktopApi";
import { menuRow, openMenuPath, rowLabel } from "../menu/menuTestUtils";
import type { SessionMenuModel } from "../menu/menuTypes";
import type { DockController, PaneId } from "../types";
import { AppMenu } from "./AppMenu";

let container: HTMLDivElement;
let root: Root;
const edit = vi.fn(async () => {});
const windowAction = vi.fn(async () => ({ maximized: false }));
const recent = [
  { path: "C:\\a", name: "alpha", lastOpenedAt: 3, exists: true },
  { path: "C:\\gone", name: "gone", lastOpenedAt: 2, exists: false },
  { path: "C:\\b", name: "beta", lastOpenedAt: 1, exists: true },
];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  (window as unknown as { desktop: unknown }).desktop = {
    folders: { recent: async () => recent },
    system: { edit, setZoom: vi.fn(async () => {}), toggleFullScreen: vi.fn(async () => {}), windowAction, openExternal: vi.fn(async () => {}) },
  } as unknown as DesktopApi;
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete (window as unknown as { desktop?: unknown }).desktop;
  edit.mockClear();
  windowAction.mockClear();
  vi.unstubAllGlobals();
});

const controller = (open: PaneId[] = ["terminal"]): DockController => ({
  state: { open, expanded: null, position: "right", size: null, columnGrow: [], rowSplit: {} },
  isOpen: id => open.includes(id), toggle: vi.fn(), open: vi.fn(), close: vi.fn(), setExpanded: vi.fn(), setPosition: vi.fn(), resetLayout: vi.fn(),
  requestFor: () => undefined, setSize: vi.fn(), setColumnGrow: vi.fn(), setRowSplit: vi.fn(),
});
const session = (extra: Partial<SessionMenuModel> = {}): SessionMenuModel => ({
  canAct: true, running: false, pinned: false, onPin: vi.fn(), onFork: vi.fn(), onArchive: vi.fn(), onDelete: vi.fn(), onExport: vi.fn(), onReview: vi.fn(), ...extra,
});

async function mount(props: Partial<React.ComponentProps<typeof AppMenu>> = {}) {
  const Host = () => {
    const anchor = React.useRef<HTMLButtonElement>(null);
    return <><button ref={anchor}>menu</button>
      <AppMenu anchor={anchor} controller={controller()} sidebarOpen restoreFocus={vi.fn()} onNew={vi.fn()} onOpenFolder={vi.fn()} onRecentFolder={vi.fn()} onSettings={vi.fn()} onToggleSidebar={vi.fn()} onClose={vi.fn()} {...props} /></>;
  };
  await act(async () => { root.render(<Host />); });
}
const rootLabels = () => [...document.querySelectorAll<HTMLElement>(".dk-menu")][0].querySelectorAll("[role^='menuitem']");

describe("AppMenu", () => {
  it("lists File, Edit, View, Window, Help and Settings at the root, plus Session when provided", async () => {
    await mount();
    expect([...rootLabels()].map(rowLabel)).toEqual(["File", "Edit", "View", "Window", "Help", "Settings…"]);
    expect([...rootLabels()].slice(0, 5).every(row => row.getAttribute("aria-haspopup") === "menu")).toBe(true);
    act(() => root.unmount());
    root = createRoot(container);
    await mount({ sessionMenu: session() });
    expect([...rootLabels()].map(rowLabel)).toEqual(["File", "Edit", "View", "Session", "Window", "Help", "Settings…"]);
  });

  it("maps existing recent folders into Recent folders and New chat in folder", async () => {
    const onRecentFolder = vi.fn(), onNewInFolder = vi.fn(), onCloseFolder = vi.fn();
    await mount({ onRecentFolder, onNewInFolder, onCloseFolder });
    openMenuPath(["File", "Recent folders"]);
    const texts = [...document.querySelectorAll(".dk-menu")].pop()!.textContent;
    expect(texts).toContain("alpha");
    expect(texts).toContain("beta");
    expect(texts).not.toContain("gone");
    act(() => menuRow("beta")!.click());
    expect(onRecentFolder).toHaveBeenCalledWith("C:\\b");
    act(() => root.unmount());
    root = createRoot(container);
    await mount({ onNewInFolder, onCloseFolder });
    openMenuPath(["File", "New chat in folder", "alpha"]);
    expect(onNewInFolder).toHaveBeenCalledWith("C:\\a");
    act(() => root.unmount());
    root = createRoot(container);
    await mount({ onNewInFolder, onCloseFolder });
    openMenuPath(["File", "New chat in folder", "No folder"]);
    expect(onNewInFolder).toHaveBeenCalledWith(null);
  });

  it("shows a disabled placeholder without recent folders", async () => {
    (window as unknown as { desktop: { folders: { recent(): Promise<unknown[]> } } }).desktop.folders.recent = async () => [];
    await mount();
    openMenuPath(["File", "Recent folders"]);
    expect(menuRow("No recent folders")!.getAttribute("aria-disabled")).toBe("true");
  });

  it("restores focus before an Edit command runs", async () => {
    const restoreFocus = vi.fn();
    await mount({ restoreFocus });
    openMenuPath(["Edit", "Paste"]);
    expect(restoreFocus).toHaveBeenCalled();
    expect(edit).toHaveBeenCalledWith("paste");
    expect(restoreFocus.mock.invocationCallOrder[0]).toBeLessThan(edit.mock.invocationCallOrder[0]);
  });

  it("reflects pane state in View > Panes and toggles through the controller", async () => {
    const c = controller(["terminal"]);
    await mount({ controller: c });
    openMenuPath(["View", "Panes"]);
    expect(menuRow("Terminal")!.getAttribute("aria-checked")).toBe("true");
    expect(menuRow("Browser")!.getAttribute("aria-checked")).toBe("false");
    act(() => menuRow("Browser")!.click());
    expect(c.toggle).toHaveBeenCalledWith("browser");
  });

  it("sets the dock position and group by from View", async () => {
    const c = controller();
    const set = vi.fn();
    await mount({ controller: c, groupBy: { value: "date", folders: false, set } });
    openMenuPath(["View", "Dock position", "Left"]);
    expect(c.setPosition).toHaveBeenCalledWith("left");
    act(() => root.unmount());
    root = createRoot(container);
    await mount({ groupBy: { value: "date", folders: false, set } });
    openMenuPath(["View", "Group by"]);
    expect(menuRow("Folder")).toBeUndefined();
    expect(menuRow("Date")!.getAttribute("aria-checked")).toBe("true");
    act(() => menuRow("Status")!.click());
    expect(set).toHaveBeenCalledWith("status");
  });

  it("disables Session actions while running and exports in the chosen format", async () => {
    const model = session({ running: true });
    await mount({ sessionMenu: model });
    openMenuPath(["Session"]);
    expect(menuRow("Fork")!.getAttribute("aria-disabled")).toBe("true");
    expect(menuRow("Archive")!.getAttribute("aria-disabled")).toBe("true");
    openMenuPath(["Export", "Markdown (.md)"]);
    expect(model.onExport).toHaveBeenCalledWith("markdown");
  });

  it("disables Session actions without an active conversation", async () => {
    await mount({ sessionMenu: session({ canAct: false }) });
    openMenuPath(["Session"]);
    expect(menuRow("Pin")!.getAttribute("aria-disabled")).toBe("true");
    expect(menuRow("Export")!.getAttribute("aria-disabled")).toBe("true");
  });

  it("Window submenu minimizes, toggles maximize and closes through the desktop API", async () => {
    await mount();
    openMenuPath(["Window", "Minimize"]);
    expect(windowAction).toHaveBeenLastCalledWith("minimize");
    act(() => root.unmount()); root = createRoot(container);
    await mount();
    openMenuPath(["Window", "Maximize / Restore"]);
    expect(windowAction).toHaveBeenLastCalledWith("maximize");
    act(() => root.unmount()); root = createRoot(container);
    await mount();
    openMenuPath(["Window", "Quit OpenCursor"]);
    expect(windowAction).toHaveBeenLastCalledWith("close");
    expect(windowAction).toHaveBeenCalledTimes(3);
  });

  it("Window menu has Zoom, Full screen and the sidebar toggle", async () => {
    const onToggleSidebar = vi.fn();
    await mount({ onToggleSidebar });
    openMenuPath(["Window", "Zoom"]);
    const labels = [...document.querySelectorAll<HTMLElement>(".dk-menu")].pop()!.textContent;
    expect(labels).toContain("Zoom in");
    act(() => root.unmount()); root = createRoot(container);
    await mount({ onToggleSidebar });
    openMenuPath(["Window", "Sidebar"]);
    expect(onToggleSidebar).toHaveBeenCalled();
  });

  it("has no flat list longer than 12 rows at any level", async () => {
    await mount({ sessionMenu: session(), onNewInFolder: vi.fn(), onCloseFolder: vi.fn(), groupBy: { value: "folder", folders: true, set: vi.fn() } });
    for (const label of ["File", "Edit", "View", "Session", "Window", "Help"]) {
      openMenuPath([label]);
      const menu = [...document.querySelectorAll<HTMLElement>(".dk-menu")].pop()!;
      expect(menu.querySelectorAll("[role^='menuitem']").length).toBeLessThanOrEqual(12);
    }
    expect(rootLabels().length).toBeLessThanOrEqual(12);
  });
});
