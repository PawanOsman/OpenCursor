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
import type { ConversationSummary } from "../../types";
import { Sidebar, sessionFolderOrder, type SidebarProps } from "./Sidebar";
import { TitleRow } from "./TitleRow";
import { DEFAULT_SIDEBAR_PREFS, type SidebarPrefs } from "./sidebarModel";

vi.mock("../panes/TerminalView", () => ({ TerminalView: () => null, readTerminalTheme: () => ({}) }));

let root: Root, container: HTMLDivElement;
const NOW = Date.now();
const LIST: ConversationSummary[] = [{ id: "c1", title: "First chat", updatedAt: NOW - 10 }, { id: "c2", title: "Second chat", updatedAt: NOW - 20 }];

function Harness(extra: Partial<SidebarProps>) {
  const [prefs, setPrefs] = React.useState<SidebarPrefs>({ ...DEFAULT_SIDEBAR_PREFS, groupBy: "date" });
  return <Sidebar conversations={LIST} activeId="c1" runningIds={new Set()} prefs={prefs} setPrefs={setPrefs}
    onNew={vi.fn()} onSearch={vi.fn()} onCustomize={vi.fn()} onSettings={vi.fn()} onSelect={vi.fn()} onFork={vi.fn()} onPin={vi.fn()} onArchive={vi.fn()} onDelete={vi.fn()} onExport={vi.fn()} {...extra} />;
}
const mount = (extra: Partial<SidebarProps> = {}) => act(() => root.render(<Harness {...extra} />));
const q = <T extends HTMLElement = HTMLElement>(selector: string) => container.querySelector<T>(selector);
const wrap = (id: string) => [...container.querySelectorAll<HTMLElement>(".dk-thread-wrap")].find(el => el.querySelector(".dk-thread-title, .dk-rename-input")?.textContent === id || el.querySelector<HTMLInputElement>(".dk-rename-input")?.value === id)!;
const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>("[role=\"menuitem\"]")].find(el => el.textContent?.includes(label));
function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => { setter.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
}
const press = (el: Element, key: string) => act(() => { el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });

beforeEach(() => {
  sessionFolderOrder.current = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe("renaming from the session list", () => {
  it("is not offered without a handler", () => {
    mount();
    act(() => wrap("First chat").querySelector<HTMLElement>(".dk-thread-more")!.click());
    expect(menuItem("Rename")).toBeUndefined();
  });

  it("the row menu starts an inline editor; Enter commits the trimmed title and shows it at once", () => {
    const onRename = vi.fn();
    mount({ onRename });
    act(() => wrap("First chat").querySelector<HTMLElement>(".dk-thread-more")!.click());
    act(() => menuItem("Rename")!.click());
    const input = q<HTMLInputElement>(".dk-rename-input")!;
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("First chat");
    expect(input.maxLength).toBe(120);
    type(input, "  Plan the   release  ");
    press(input, "Enter");
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onRename).toHaveBeenCalledWith("c1", "Plan the release");
    expect(q(".dk-rename-input")).toBeNull();
    expect(q(".dk-thread-title")?.textContent).toBe("Plan the release");
  });

  it("double click edits, F2 edits, Escape cancels without a call", () => {
    const onRename = vi.fn();
    mount({ onRename });
    act(() => { wrap("Second chat").querySelector(".dk-thread")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })); });
    expect(q<HTMLInputElement>(".dk-rename-input")?.value).toBe("Second chat");
    type(q<HTMLInputElement>(".dk-rename-input")!, "Changed");
    press(q(".dk-rename-input")!, "Escape");
    expect(q(".dk-rename-input")).toBeNull();
    expect(onRename).not.toHaveBeenCalled();
    act(() => { wrap("First chat").dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true })); });
    expect(q<HTMLInputElement>(".dk-rename-input")?.value).toBe("First chat");
  });

  it("an empty title resets to the automatic one, an unchanged title is a cancel, blur commits", () => {
    const onRename = vi.fn();
    mount({ onRename });
    const edit = (id: string) => { act(() => { wrap(id).querySelector(".dk-thread")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })); }); return q<HTMLInputElement>(".dk-rename-input")!; };
    let input = edit("First chat");
    type(input, "   ");
    press(input, "Enter");
    expect(onRename).toHaveBeenLastCalledWith("c1", "");
    input = edit("First chat");
    press(input, "Enter");
    expect(onRename).toHaveBeenCalledTimes(1);
    input = edit("Second chat");
    type(input, "Via blur");
    act(() => { input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    expect(onRename).toHaveBeenLastCalledWith("c2", "Via blur");
  });

  it("clicks and keys inside the editor never select the row", () => {
    const onSelect = vi.fn();
    mount({ onRename: vi.fn(), onSelect });
    act(() => { wrap("Second chat").querySelector(".dk-thread")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })); });
    onSelect.mockClear();
    act(() => q(".dk-rename-input")!.click());
    press(q(".dk-rename-input")!, " ");
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("renaming from the title row", () => {
  const baseProps = {
    title: "Open chat", titleMenu: null, environment: { platform: "win32" } as never, onChooseFolder: vi.fn(), root: undefined, controller: { open: vi.fn(), isOpen: () => false, toggle: vi.fn(), close: vi.fn(), state: { panes: [] } } as never,
    usedTokens: 0, contextTotal: 1000, changeCount: 0, runningCount: 0, detailsOpen: false, onToggleDetails: vi.fn(),
  };
  it("the pencil and a double click edit a started session; commit posts the new title", async () => {
    const onRename = vi.fn();
    await act(async () => root.render(<TitleRow {...baseProps} sessionId="c9" onRename={onRename} />));
    expect(q(".dk-title")?.textContent).toBe("Open chat");
    act(() => q<HTMLElement>(".dk-title-edit")!.click());
    const input = q<HTMLInputElement>(".dk-rename-input")!;
    expect(input.value).toBe("Open chat");
    type(input, "Renamed");
    press(input, "Enter");
    expect(onRename).toHaveBeenCalledWith("c9", "Renamed");
    expect(q(".dk-title")?.textContent).toBe("Renamed");
    act(() => { q(".dk-title")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })); });
    expect(q(".dk-rename-input")).not.toBeNull();
  });

  it("is not available for an unsent chat or a subagent view, and the menu request opens the editor", async () => {
    const onRename = vi.fn();
    await act(async () => root.render(<TitleRow {...baseProps} onRename={onRename} renameTick={0} />));
    expect(q(".dk-title-edit")).toBeNull();
    await act(async () => root.render(<TitleRow {...baseProps} sessionId="c9" onRename={onRename} renameTick={0} />));
    expect(q(".dk-rename-input")).toBeNull();
    await act(async () => root.render(<TitleRow {...baseProps} sessionId="c9" onRename={onRename} renameTick={1} />));
    expect(q(".dk-rename-input")).not.toBeNull();
  });
});
