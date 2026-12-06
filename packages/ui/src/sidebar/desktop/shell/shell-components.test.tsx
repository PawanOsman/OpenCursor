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
import { Icon } from "../../../shared/icons";
import { DkMenu, type DkMenuItem } from "../Menu";
import { claimRequest, isFreshRequest, resetRequests } from "../panes/requests";
import { readStored, usePersistedState } from "../storage";
import type { DockController, PaneId } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { PaneToggles } from "./PaneToggles";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  try { localStorage.clear(); } catch { /* storage unavailable */ }
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("DkMenu", () => {
  function Host({ items, onClose }: { items: DkMenuItem[]; onClose(): void }) {
    const anchor = React.useRef<HTMLButtonElement>(null);
    return <><button ref={anchor}>open</button><DkMenu anchor={anchor} items={items} label="Test menu" onClose={onClose} /></>;
  }
  const menu = () => document.querySelector<HTMLElement>('[role="menu"]')!;
  const key = (name: string) => act(() => { menu().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })); });

  it("moves with the arrow keys, announces the active item and selects with Enter", () => {
    const first = vi.fn(), second = vi.fn(), onClose = vi.fn();
    act(() => root.render(<Host onClose={onClose} items={[{ label: "One", icon: "plus", onSelect: first }, { kind: "separator" }, { label: "Two", disabled: true, onSelect: vi.fn() }, { label: "Three", onSelect: second }]} />));
    expect(menu().getAttribute("aria-activedescendant")).toBeNull();
    key("ArrowDown");
    const activeId = () => menu().getAttribute("aria-activedescendant")!;
    expect(document.getElementById(activeId())?.textContent).toBe("One");
    key("ArrowDown"); // skips the separator and the disabled row
    expect(document.getElementById(activeId())?.textContent).toBe("Three");
    key("ArrowDown"); // wraps
    expect(document.getElementById(activeId())?.textContent).toBe("One");
    key("End");
    key("Enter");
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledWith("select");
  });

  it("closes on Escape", () => {
    const onClose = vi.fn();
    act(() => root.render(<Host onClose={onClose} items={[{ label: "One", onSelect: vi.fn() }]} />));
    key("Escape");
    expect(onClose).toHaveBeenCalledWith("escape");
  });

  it("keeps a label column for rows without an icon when other rows have one", () => {
    act(() => root.render(<Host onClose={vi.fn()} items={[{ label: "With", icon: "plus", onSelect: vi.fn() }, { label: "Without", onSelect: vi.fn() }]} />));
    const rows = [...menu().querySelectorAll<HTMLElement>(".dk-menu-item")];
    expect(rows.map(row => row.querySelector(".dk-menu-mark, svg") !== null)).toEqual([true, true]);
  });
});

describe("ConfirmDialog", () => {
  it("focuses Cancel for a destructive action and the confirm button otherwise", () => {
    act(() => root.render(<ConfirmDialog title="Delete?" body="x" confirmLabel="Delete" danger onConfirm={vi.fn()} onCancel={vi.fn()} />));
    expect(document.activeElement?.textContent).toBe("Cancel");
    act(() => root.render(<ConfirmDialog title="Go?" body="x" confirmLabel="Go" onConfirm={vi.fn()} onCancel={vi.fn()} />));
    act(() => root.unmount());
    root = createRoot(container);
    act(() => root.render(<ConfirmDialog title="Go?" body="x" confirmLabel="Go" onConfirm={vi.fn()} onCancel={vi.fn()} />));
    expect(document.activeElement?.textContent).toBe("Go");
  });
});

describe("PaneToggles", () => {
  const controller = (open: PaneId[]): DockController => ({
    state: { open, expanded: null, position: "right", size: null, columnGrow: [], rowSplit: {} },
    isOpen: id => open.includes(id), toggle: vi.fn(), open: vi.fn(), close: vi.fn(), setExpanded: vi.fn(), setPosition: vi.fn(), resetLayout: vi.fn(),
    requestFor: () => undefined, setSize: vi.fn(), setColumnGrow: vi.fn(), setRowSplit: vi.fn(),
  });
  it("puts the pending and running counts in the button names", () => {
    act(() => root.render(<PaneToggles controller={controller([])} changeCount={3} runningCount={2} />));
    const names = [...container.querySelectorAll("button[data-dk-toggle]")].map(button => button.getAttribute("aria-label"));
    expect(names).toContain("Changes, 3 pending");
    expect(names).toContain("Tasks, 2 running");
    expect(names).toContain("Terminal");
    expect(container.querySelector(".dk-badge")?.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("Icon", () => {
  it("keeps its glyph nodes across re-renders (a click on the old path would otherwise be lost)", () => {
    act(() => root.render(<Icon name="plus" />));
    const path = container.querySelector("svg")!.firstElementChild;
    expect(path).toBeTruthy();
    act(() => root.render(<Icon name="plus" size={20} />));
    expect(container.querySelector("svg")!.firstElementChild).toBe(path);
  });
});

describe("usePersistedState", () => {
  function Probe({ onValue }: { onValue(set: (value: number | ((previous: number) => number)) => void, value: number): void }) {
    const [value, set] = usePersistedState<number>("probe", 1, (v): v is number => typeof v === "number");
    onValue(set, value);
    return null;
  }
  it("writes after a short pause, not on every change, and flushes on unmount", () => {
    vi.useFakeTimers();
    let set!: (value: number | ((previous: number) => number)) => void;
    act(() => root.render(<Probe onValue={s => { set = s; }} />));
    expect(readStored("probe", 0)).toBe(0);
    act(() => { set(2); set(prev => prev + 1); });
    expect(readStored("probe", 0)).toBe(0);
    act(() => { vi.advanceTimersByTime(200); });
    expect(readStored("probe", 0)).toBe(3);
    act(() => set(9));
    act(() => root.unmount());
    expect(readStored("probe", 0)).toBe(9);
    root = createRoot(container);
  });
});

describe("pane open requests", () => {
  it("are acted on once per kind, also after the pane remounts", () => {
    resetRequests();
    const request = { nonce: 5, arg: { kind: "url", url: "https://example.com" } } as const;
    expect(isFreshRequest("url", request)).toBe(true);
    expect(isFreshRequest("file", request)).toBe(false);
    expect(claimRequest("url", request)).toBe(true);
    expect(claimRequest("url", request)).toBe(false);
    expect(isFreshRequest("url", request)).toBe(false);
    expect(claimRequest("url", { ...request, nonce: 6 })).toBe(true);
    expect(claimRequest("url", undefined)).toBe(false);
  });
});
