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
import type { DesktopLayoutProps } from "../desktop/types";
import { DesktopLayout } from "./DesktopLayout";
import { setMotionPreference } from "../../shared/motionPreference";

vi.mock("../desktop/dock/PaneDock", () => ({
  PaneDock: ({ controller }: { controller: { state: { open: string[] } } }) => controller.state.open.length
    ? <div className="dk-dock">{controller.state.open.map(id => <section key={id} className="dk-pane" data-pane={id} />)}</div> : null,
}));

let root: Root, container: HTMLDivElement;
const NOW = Date.now();
function props(extra: Partial<DesktopLayoutProps> = {}): DesktopLayoutProps {
  const noop = vi.fn();
  return {
    environment: { workspace: "C:\\proj", branch: "main", elevated: true, platform: "win32" },
    conversations: [{ id: "A", title: "First task", updatedAt: NOW }, { id: "B", title: "Second task", updatedAt: NOW - 1000 }],
    activeId: "A", runningIds: new Set(["B"]), title: "First task",
    titleMenu: <button className="dk-icon-btn" aria-label="More" />,
    session: { conversationId: "A", root: "C:\\proj", running: false, turns: [], pendingChanges: [{ path: "C:\\proj\\a.ts", existedBefore: true }], usedTokens: 32_000, contextTotal: 128_000,
      actions: { reviewChange: noop, keepChange: noop, undoChange: noop, keepAll: noop, undoAll: noop, stopTask: noop, openSubagent: noop } },
    onNew: vi.fn(), onSelect: vi.fn(), onSearch: vi.fn(), onSettings: vi.fn(), onCustomize: vi.fn(), onFork: vi.fn(), onPin: vi.fn(), onArchive: vi.fn(), onDelete: vi.fn(), onExport: vi.fn(),
    onChooseFolder: vi.fn(), onNewWorktree: vi.fn(), chat: <div data-testid="chat" />,
    ...extra,
  };
}
const mount = (p: DesktopLayoutProps) => act(() => root.render(<DesktopLayout {...p} />));
const q = (selector: string) => container.querySelector<HTMLElement>(selector);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try { localStorage.clear(); } catch { /* ignore */ }
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe("DesktopLayout", () => {
  it("renders chrome, sidebar and workbench around the chat", () => {
    mount(props());
    expect(q(".dk-chrome")).toBeTruthy();
    expect(q(".dk-titlebar .dk-title")?.textContent).toBe("First task");
    expect(q(".dk-sidebar")).toBeTruthy();
    expect(q(".dk-workbench .dk-chat-slot [data-testid='chat']")).toBeTruthy();
    expect(q(".dk-inspector")).toBeNull();
    expect(q(".dk-folder-pill")?.textContent).toContain("proj");
    expect(q(".dk-branch")?.textContent).toContain("main");
    expect(q(".dk-chip.elevated")?.textContent).toBe("Admin");
    expect(q(".dk-ctx")?.textContent).toBe("25%");
    expect(q('[data-dk-toggle="changes"] .dk-badge')?.textContent).toBe("1");
  });

  it("lists conversations with a running spinner and selects on click", () => {
    const p = props();
    mount(p);
    const rows = [...container.querySelectorAll<HTMLElement>(".dk-thread")];
    expect(rows.map(row => row.querySelector(".dk-thread-title")?.textContent)).toEqual(["First task", "Second task"]);
    expect(rows[1].querySelector(".status-spinner")).toBeTruthy();
    act(() => rows[1].click());
    expect(p.onSelect).toHaveBeenCalledWith("B");
  });

  it("collapses a group and toggles the sidebar", () => {
    mount(props());
    act(() => q(".dk-group-label")!.click());
    expect(container.querySelectorAll(".dk-thread")).toHaveLength(0);
    act(() => q('[data-dk="sidebar-toggle"]')!.click());
    expect(q(".dk-sidebar")).toBeNull();
    expect(q(".dk-frame")?.dataset.sidebar).toBe("closed");
  });

  it("opens and closes panes from the toggle buttons", () => {
    mount(props());
    const files = q('[data-dk-toggle="files"]')!;
    expect(files.getAttribute("aria-pressed")).toBe("false");
    act(() => files.click());
    expect(q('[data-pane="files"]')).toBeTruthy();
    expect(files.getAttribute("aria-pressed")).toBe("true");
    expect(q(".dk-workbench")?.dataset.dock).toBe("right");
    act(() => files.click());
    expect(q('[data-pane="files"]')).toBeNull();
  });

  it("goes through the new, search and settings actions", () => {
    const p = props();
    mount(p);
    act(() => q('[data-dk="new"]')!.click());
    act(() => q('[data-dk="search"]')!.click());
    act(() => q('[data-dk="settings"]')!.click());
    expect([p.onNew, p.onSearch, p.onSettings].every(fn => (fn as ReturnType<typeof vi.fn>).mock.calls.length === 1)).toBe(true);
  });

  it("shows the settings dialog when the host opens it, over the whole window", () => {
    let fire: ((event: { type: "open" } | { type: "close" }) => void) | undefined;
    const settings = { open: vi.fn(), close: vi.fn(), post: vi.fn(), onMessage: () => () => {}, onEvent: (listener: typeof fire) => { fire = listener; return () => { fire = undefined; }; } };
    setMotionPreference("reduced");
    vi.stubGlobal("desktop", { settings });
    mount(props());
    expect(document.querySelector('[role="dialog"][aria-label="Settings"]')).toBeNull();
    act(() => fire!({ type: "open" }));
    const dialog = document.querySelector('[role="dialog"][aria-label="Settings"]');
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    expect(dialog?.closest(".dk-frame")).toBeTruthy();
    act(() => fire!({ type: "close" }));
    expect(document.querySelector('[role="dialog"][aria-label="Settings"]')).toBeNull();
  });

  it("shows a back button for a subagent transcript", () => {
    const onBack = vi.fn();
    mount(props({ title: "Sub task", subagent: { title: "Sub task", onBack } }));
    act(() => container.querySelector<HTMLElement>('[aria-label="Back to conversation"]')!.click());
    expect(onBack).toHaveBeenCalled();
  });

  it("deletes only after confirmation", () => {
    const p = props();
    mount(p);
    act(() => q('[aria-label^="Actions for First task"]')!.click());
    const del = [...document.querySelectorAll<HTMLElement>(".dk-menu-item")].find(item => item.textContent === "Delete")!;
    act(() => del.click());
    expect(p.onDelete).not.toHaveBeenCalled();
    const confirm = [...document.querySelectorAll<HTMLElement>(".modal-actions button")].find(button => button.textContent === "Delete")!;
    act(() => confirm.click());
    expect(p.onDelete).toHaveBeenCalledWith("A");
  });
});
