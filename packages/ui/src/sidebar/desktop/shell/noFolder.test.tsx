/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopApi } from "../../../shared/desktopApi";
import { NoFolderNotice } from "../panes/NoFolderNotice";
import { TerminalPane } from "../panes/TerminalPane";
import { ChangesPane } from "../panes/ChangesPane";
import { DesktopSessionContext } from "../sessionContext";
import type { DesktopSessionData, PaneProps } from "../types";
import { EnvPills } from "./EnvPills";
import { TitleRow } from "./TitleRow";

// xterm needs a canvas, which jsdom lacks; the empty state renders before any terminal view.
vi.mock("../panes/TerminalView", () => ({ TerminalView: () => null, readTerminalTheme: () => ({}) }));

let container: HTMLDivElement;
let root: Root;
let desktop: { selectWorkspace: ReturnType<typeof vi.fn>; state: ReturnType<typeof vi.fn>; terminal: Record<string, ReturnType<typeof vi.fn>>; folders: { recent: ReturnType<typeof vi.fn> }; system: Record<string, ReturnType<typeof vi.fn>> };

const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const text = () => container.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll<HTMLElement>("button, [role='menuitem']")].find(el => el.textContent?.includes(label));
const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>("[role='menuitem']")].find(el => el.textContent?.includes(label));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  desktop = {
    selectWorkspace: vi.fn(async () => ({})),
    state: vi.fn(async () => ({ platform: "win32", elevated: false })),
    terminal: { list: vi.fn(async () => []), profiles: vi.fn(async () => []), create: vi.fn(), kill: vi.fn(), onExit: vi.fn(() => () => {}) },
    folders: { recent: vi.fn(async () => []) },
    system: { reveal: vi.fn(async () => undefined) },
  };
  (window as unknown as { desktop: unknown }).desktop = desktop as unknown as DesktopApi;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("EnvPills without a folder", () => {
  it("shows No folder and no close action", async () => {
    await act(async () => root.render(<EnvPills environment={{ platform: "win32" }} onChooseFolder={vi.fn()} onCloseFolder={vi.fn()} onNewWorktree={vi.fn()} />));
    expect(text()).toContain("No folder");
    expect(text()).not.toContain("Select folder");
    expect(menuItem("No folder")).toBeUndefined();
  });

  it("offers Open folder and switches to a recent folder without a confirmation", async () => {
    desktop.folders.recent.mockResolvedValue([{ name: "app", path: "C:\work\app", exists: true }]);
    const choose = vi.fn();
    await act(async () => root.render(<EnvPills environment={{ platform: "win32" }} onChooseFolder={choose} onNewWorktree={vi.fn()} />));
    await act(async () => { button("No folder")!.click(); });
    await flush();
    expect(button("Open folder")).toBeTruthy();
    await act(async () => { button("app")!.click(); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(choose).toHaveBeenCalledWith("C:\work\app");
  });
});

describe("title row folder pill without a folder", () => {
  const controller = { open: vi.fn(), isOpen: () => false, toggle: vi.fn(), setPosition: vi.fn(), resetLayout: vi.fn(), setExpanded: vi.fn() } as never;
  const render = (choose: (path?: string) => void) => act(async () => root.render(
    <TitleRow title="Chat" root={undefined} titleMenu={null} environment={{ platform: "win32" }} onChooseFolder={choose} controller={controller} usedTokens={0} contextTotal={0} changeCount={0} runningCount={0} detailsOpen={false} onToggleDetails={vi.fn()} />));

  it("opens a menu with recent folders instead of the bare folder dialog", async () => {
    desktop.folders.recent.mockResolvedValue([{ name: "app", path: "C:\work\app", exists: true }]);
    const choose = vi.fn();
    await render(choose);
    await act(async () => { button("No folder")!.click(); });
    await flush();
    expect(choose).not.toHaveBeenCalled();
    expect(button("Open folder")).toBeTruthy();
    expect(menuItem("No folder")).toBeUndefined();
    await act(async () => { button("app")!.click(); });
    expect(choose).toHaveBeenCalledWith("C:\work\app");
  });
});

describe("EnvPills with a folder", () => {
  const open = async (onCloseFolder?: () => void) => {
    await act(async () => root.render(<EnvPills environment={{ workspace: "C:\work\app", platform: "win32" }} onChooseFolder={vi.fn()} onCloseFolder={onCloseFolder} onNewWorktree={vi.fn()} />));
    await act(async () => { button("app")!.click(); });
    await flush();
  };

  it("offers No folder and switches at once, without a dialog", async () => {
    const close = vi.fn();
    await open(close);
    await act(async () => { button("No folder")!.click(); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(close).toHaveBeenCalledOnce();
  });

  it("hides the action when the host cannot close folders", async () => {
    await open(undefined);
    expect(menuItem("No folder")).toBeUndefined();
  });
});

describe("panes without a folder", () => {
  const props: PaneProps = { root: undefined, expanded: false, visible: true, onExpand: vi.fn(), onClose: vi.fn(), onOpenPane: vi.fn() };
  const session: DesktopSessionData = { root: undefined, turns: [], running: false, usedTokens: 0, contextTotal: 0, pendingChanges: [] } as unknown as DesktopSessionData;

  it("explains that chat works and opens the picker in one click", async () => {
    await act(async () => root.render(<NoFolderNotice purpose="open a terminal" />));
    expect(text()).toContain("No folder open");
    expect(text()).toContain("keep chatting without one");
    await act(async () => { button("Open folder")!.click(); });
    expect(desktop.selectWorkspace).toHaveBeenCalledOnce();
  });

  it("surfaces a refused switch", async () => {
    desktop.selectWorkspace.mockRejectedValueOnce(new Error("Stop active agent runs before changing folders."));
    await act(async () => root.render(<NoFolderNotice purpose="browse its files" />));
    await act(async () => { button("Open folder")!.click(); });
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Stop active agent runs");
  });

  it("is used by the terminal and changes panes", async () => {
    await act(async () => root.render(<TerminalPane {...props} />));
    await flush();
    expect(container.querySelector('[data-dk="no-folder"]')).toBeTruthy();
    await act(async () => root.render(<DesktopSessionContext.Provider value={session}><ChangesPane {...props} /></DesktopSessionContext.Provider>));
    await flush();
    expect(container.querySelector('[data-dk="no-folder"]')?.textContent).toContain("see its changes");
  });
});

describe("long recent-folder lists collapse into a Recent folders submenu", () => {
  const many = Array.from({ length: 6 }, (_, i) => ({ name: `proj${i}`, path: `C:\w\proj${i}`, exists: true }));
  const row = (label: string) => [...document.querySelectorAll<HTMLElement>("[role^='menuitem']")].find(el => el.querySelector(".dk-menu-text")?.textContent === label);

  it("title row folder menu", async () => {
    desktop.folders.recent.mockResolvedValue(many);
    const choose = vi.fn();
    const controller = { open: vi.fn(), isOpen: () => false, toggle: vi.fn(), setPosition: vi.fn(), resetLayout: vi.fn(), setExpanded: vi.fn() } as never;
    await act(async () => root.render(<TitleRow title="Chat" root={undefined} titleMenu={null} environment={{ platform: "win32" }} onChooseFolder={choose} controller={controller} usedTokens={0} contextTotal={0} changeCount={0} runningCount={0} detailsOpen={false} onToggleDetails={vi.fn()} />));
    await act(async () => { button("No folder")!.click(); });
    await flush();
    expect(row("proj0")).toBeUndefined();
    expect(row("Recent folders")!.getAttribute("aria-haspopup")).toBe("menu");
    await act(async () => { row("Recent folders")!.click(); });
    await act(async () => { row("proj3")!.click(); });
    expect(choose).toHaveBeenCalledWith("C:\w\proj3");
  });

  it("composer folder pill", async () => {
    desktop.folders.recent.mockResolvedValue(many);
    await act(async () => root.render(<EnvPills environment={{ platform: "win32" }} onChooseFolder={vi.fn()} onNewWorktree={vi.fn()} />));
    await act(async () => { button("No folder")!.click(); });
    await flush();
    expect(row("proj0")).toBeUndefined();
    await act(async () => { row("Recent folders")!.click(); });
    expect(row("proj5")).toBeTruthy();
  });
});
