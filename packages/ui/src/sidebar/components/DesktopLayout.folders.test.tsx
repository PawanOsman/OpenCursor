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
import { openMenuPath } from "../desktop/menu/menuTestUtils";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionFolder } from "@opencursor/core/shared/sessionFolders";
import type { DesktopLayoutProps } from "../desktop/types";
import { storageKey } from "../desktop/storage";
import { DEFAULT_SIDEBAR_PREFS } from "../desktop/shell/sidebarModel";
import { DesktopLayout } from "./DesktopLayout";

vi.mock("../desktop/dock/PaneDock", () => ({ PaneDock: () => null }));

let root: Root, container: HTMLDivElement;
const NOW = Date.now();
const FOLDERS: SessionFolder[] = [
  { id: "a", kind: "folder", path: "C:\\work\\alpha", name: "alpha", current: true, count: 1, lastActivityAt: NOW },
  { id: "b", kind: "folder", path: "C:\\work\\beta", name: "beta", current: false, count: 1, lastActivityAt: NOW - 1000 },
];
function props(extra: Partial<DesktopLayoutProps> = {}): DesktopLayoutProps {
  const noop = vi.fn();
  return {
    environment: { workspace: "C:\\work\\alpha", platform: "win32" },
    conversations: [{ id: "A", title: "First task", updatedAt: NOW, folderId: "a" }, { id: "B", title: "Second task", updatedAt: NOW - 1000, folderId: "b" }],
    activeId: "A", runningIds: new Set(), title: "First task", titleMenu: null,
    session: { conversationId: "A", root: "C:\\work\\alpha", running: false, turns: [], pendingChanges: [], usedTokens: 0, contextTotal: 128_000,
      actions: { reviewChange: noop, keepChange: noop, undoChange: noop, keepAll: noop, undoAll: noop, stopTask: noop, openSubagent: noop } },
    folders: FOLDERS, currentFolderId: "a",
    onNew: vi.fn(), onSelect: vi.fn(), onSearch: vi.fn(), onSettings: vi.fn(), onCustomize: vi.fn(), onFork: vi.fn(), onPin: vi.fn(), onArchive: vi.fn(), onDelete: vi.fn(), onExport: vi.fn(),
    onChooseFolder: vi.fn(), onNewWorktree: vi.fn(), onNewInFolder: vi.fn(), onFolderAction: vi.fn(), chat: <div data-testid="chat" />,
    ...extra,
  };
}
const mount = (p: DesktopLayoutProps) => act(() => root.render(<DesktopLayout {...p} />));
const q = (selector: string) => container.querySelector<HTMLElement>(selector);
const all = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)];
const flushStorage = () => act(() => { vi.advanceTimersByTime(400); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try { localStorage.clear(); } catch { /* ignore */ }
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("DesktopLayout with folders", () => {
  it("groups the sessions by folder by default and passes the folder actions through", () => {
    const p = props();
    mount(p);
    expect(all(".dk-folder-title").map(el => el.textContent)).toEqual(["alpha", "beta"]);
    act(() => all(".dk-folder-add")[1].click());
    expect(p.onNewInFolder).toHaveBeenCalledWith("b");
    act(() => all(".dk-folder-more")[1].click());
    act(() => [...document.querySelectorAll<HTMLElement>("[role='menuitem']")].find(el => el.textContent?.includes("Open folder"))!.click());
    expect(p.onFolderAction).toHaveBeenCalledWith("b", "open");
  });

  it("selects a session of another folder without any confirmation dialog", () => {
    const p = props();
    mount(p);
    act(() => all(".dk-thread")[1].click());
    expect(p.onSelect).toHaveBeenCalledWith("B");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("falls back to date groups without a folder table", () => {
    mount(props({ folders: undefined, currentFolderId: undefined }));
    expect(all(".dk-folder-head")).toHaveLength(0);
    expect(q(".dk-group-label")?.textContent).toContain("Today");
  });

  it("migrates the old stored grouping once: date becomes folder, an explicit status stays", () => {
    localStorage.setItem(storageKey("sidebar"), JSON.stringify({ ...DEFAULT_SIDEBAR_PREFS, groupBy: "date" }));
    mount(props());
    expect(all(".dk-folder-head")).toHaveLength(2);
    act(() => root.unmount());
    root = createRoot(container);
    localStorage.clear();
    localStorage.setItem(storageKey("sidebar"), JSON.stringify({ ...DEFAULT_SIDEBAR_PREFS, groupBy: "status" }));
    mount(props());
    expect(all(".dk-folder-head")).toHaveLength(0);
    expect(q(".dk-group-label")?.textContent).toContain("Idle");
  });

  it("persists the Group by choice in sidebar.v2 and restores it after a reload", () => {
    vi.useFakeTimers();
    mount(props());
    act(() => q('[aria-label="Filter and sort"]')!.click());
    openMenuPath(["Group by"]);
    act(() => [...document.querySelectorAll<HTMLElement>("[role='menuitemradio']")].find(el => el.textContent?.startsWith("Date"))!.click());
    flushStorage();
    expect(JSON.parse(localStorage.getItem(storageKey("sidebar.v2")) ?? "{}").groupBy).toBe("date");
    act(() => root.unmount());
    root = createRoot(container);
    mount(props());
    expect(all(".dk-folder-head")).toHaveLength(0);
  });

  describe("narrow drawer", () => {
    beforeEach(() => {
      vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    });

    it("shows folder groups in the drawer and closes it after picking a session or a folder chat", () => {
      const p = props();
      mount(p);
      expect(q(".dk-sidebar")).toBeNull();
      act(() => q('[data-dk="sidebar-toggle"]')!.click());
      expect(all(".dk-folder-head")).toHaveLength(2);
      act(() => all(".dk-thread")[1].click());
      expect(p.onSelect).toHaveBeenCalledWith("B");
      expect(q(".dk-sidebar")).toBeNull();
      act(() => q('[data-dk="sidebar-toggle"]')!.click());
      act(() => all(".dk-folder-add")[1].click());
      expect(p.onNewInFolder).toHaveBeenCalledWith("b");
      expect(q(".dk-sidebar")).toBeNull();
    });
  });
});
