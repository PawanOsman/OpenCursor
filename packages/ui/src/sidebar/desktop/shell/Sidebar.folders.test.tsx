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
import { FOLDER_ROWS, Sidebar, sessionFolderOrder, type SidebarProps } from "./Sidebar";
import { DEFAULT_SIDEBAR_PREFS, type SidebarPrefs } from "./sidebarModel";
import { useFolderSwitch } from "./ConfirmDialog";

let root: Root, container: HTMLDivElement;
const NOW = Date.now();
const conv = (id: string, folderId: string | undefined, ago = 1000, extra: Partial<ConversationSummary> = {}): ConversationSummary => ({ id, title: `Task ${id}`, updatedAt: NOW - ago, folderId, ...extra });
const folder = (id: string, name: string, extra: Partial<SessionFolder> = {}): SessionFolder => ({ id, kind: "folder", path: `C:\\work\\${name}`, name, current: false, count: 1, lastActivityAt: NOW, ...extra });
const FOLDERS: SessionFolder[] = [
  folder("a", "alpha", { current: true }),
  folder("b", "beta"),
  { id: "none", kind: "none", name: "No folder", current: false, count: 1, lastActivityAt: 0 },
];
const LIST = [conv("a1", "a", 10), conv("a2", "a", 20), conv("b1", "b", 30), conv("n1", "none", 40)];

function Harness(extra: Partial<SidebarProps> & { initial?: Partial<SidebarPrefs>; log?: SidebarPrefs[] }) {
  const [prefs, setPrefs] = React.useState<SidebarPrefs>({ ...DEFAULT_SIDEBAR_PREFS, ...extra.initial });
  extra.log?.push(prefs);
  return <Sidebar conversations={LIST} activeId="a1" runningIds={new Set()} prefs={prefs} setPrefs={setPrefs}
    onNew={vi.fn()} onSearch={vi.fn()} onCustomize={vi.fn()} onSettings={vi.fn()} onSelect={vi.fn()} onFork={vi.fn()} onPin={vi.fn()} onArchive={vi.fn()} onDelete={vi.fn()} onExport={vi.fn()}
    folders={FOLDERS} currentFolderId="a" {...extra} />;
}
const mount = (extra: Parameters<typeof Harness>[0] = {}) => act(() => root.render(<Harness {...extra} />));
const q = (selector: string) => container.querySelector<HTMLElement>(selector);
const all = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)];
const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>("[role='menuitem'], [role='menuitemradio'], [role='menuitemcheckbox']")].find(el => el.textContent?.includes(label));

beforeEach(() => {
  sessionFolderOrder.current = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe("Sidebar grouped by folder", () => {
  it("renders every folder with its path as tooltip, count and the current one emphasised", () => {
    mount();
    const heads = all(".dk-folder-head");
    expect(heads.map(h => h.querySelector(".dk-folder-title")?.textContent)).toEqual(["alpha", "beta", "No folder"]);
    expect(heads.map(h => h.querySelector(".dk-group-count")?.textContent)).toEqual(["2", "1", "1"]);
    expect(heads[0].querySelector<HTMLElement>(".dk-folder-label")?.title).toBe("C:\\work\\alpha");
    expect(heads[0].classList.contains("current")).toBe(true);
    expect(heads[0].querySelector(".dk-folder-label")?.getAttribute("aria-current")).toBe("true");
    expect(heads[1].querySelector(".dk-folder-label")?.getAttribute("aria-current")).toBeNull();
    expect(all(".dk-thread")).toHaveLength(4);
  });

  it("shows a running dot on the folder of a running session in another folder", () => {
    mount({ runningIds: new Set(["b1"]) });
    const heads = all(".dk-folder-head");
    expect(heads[0].querySelector(".dk-folder-dot")).toBeNull();
    expect(heads[1].querySelector(".dk-folder-dot")).toBeTruthy();
    expect(all(".dk-thread .status-spinner")).toHaveLength(1);
  });

  it("starts a new chat in a folder from the header button without selecting a session", () => {
    const onNewInFolder = vi.fn();
    const onSelect = vi.fn();
    mount({ onNewInFolder, onSelect });
    act(() => all(".dk-folder-add")[1].click());
    expect(onNewInFolder).toHaveBeenCalledWith("b");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("selects a session of another folder with a plain onSelect", () => {
    const onSelect = vi.fn();
    mount({ onSelect });
    act(() => all(".dk-thread")[2].click());
    expect(onSelect).toHaveBeenCalledWith("b1");
  });

  it("collapses a folder and remembers it in the prefs", () => {
    const log: SidebarPrefs[] = [];
    mount({ log });
    act(() => all(".dk-folder-label")[1].click());
    expect(all(".dk-thread")).toHaveLength(3);
    expect(log[log.length - 1].collapsed).toEqual(["folder:b"]);
    expect(all(".dk-folder-label")[1].getAttribute("aria-expanded")).toBe("false");
  });

  it("offers Open folder and New chat in the header menu, but not for the current folder's Open", () => {
    const onFolderAction = vi.fn();
    mount({ onFolderAction });
    act(() => all(".dk-folder-more")[1].click());
    expect(menuItem("New chat in beta")).toBeTruthy();
    act(() => menuItem("Open folder")!.click());
    expect(onFolderAction).toHaveBeenCalledWith("b", "open");
    act(() => all(".dk-folder-more")[0].click());
    expect(menuItem("Open folder")).toBeUndefined();
  });

  it("dims a missing folder and disables new chat, without offering a Locate action that does nothing", () => {
    const onFolderAction = vi.fn();
    mount({ folders: [FOLDERS[0], { ...FOLDERS[1], exists: false }, FOLDERS[2]], onFolderAction });
    const head = all(".dk-folder-head")[1];
    expect(head.classList.contains("missing")).toBe(true);
    expect(head.querySelector<HTMLElement>(".dk-folder-label")?.title).toContain("Folder not found");
    expect(head.querySelector<HTMLButtonElement>(".dk-folder-add")?.disabled).toBe(true);
    expect(all(".dk-group")[1].classList.contains("is-missing")).toBe(true);
    act(() => head.querySelector<HTMLElement>(".dk-folder-more")!.click());
    expect(menuItem("Locate folder")).toBeUndefined();
    expect(onFolderAction).not.toHaveBeenCalled();
  });

  it("keeps an empty current folder visible with a hint", () => {
    act(() => root.render(<Sidebar {...({} as SidebarProps)} conversations={[conv("b1", "b")]} activeId={undefined} runningIds={new Set()} prefs={DEFAULT_SIDEBAR_PREFS} setPrefs={vi.fn()}
      onNew={vi.fn()} onSearch={vi.fn()} onCustomize={vi.fn()} onSettings={vi.fn()} onSelect={vi.fn()} onFork={vi.fn()} onPin={vi.fn()} onArchive={vi.fn()} onDelete={vi.fn()} onExport={vi.fn()}
      folders={FOLDERS} currentFolderId="a" />));
    expect(all(".dk-folder-title").map(el => el.textContent)).toEqual(["beta", "alpha"]);
    expect(q(".dk-folder-empty")?.textContent).toBe("No chats yet");
  });

  it("limits a long folder to the first rows with Show more, but never hides the open session (and does not expand the rest)", () => {
    const many = Array.from({ length: FOLDER_ROWS + 4 }, (_, i) => conv(`m${i}`, "a", i * 10));
    const render = (activeId?: string) => act(() => root.render(<Sidebar conversations={many} activeId={activeId} runningIds={new Set()} prefs={DEFAULT_SIDEBAR_PREFS} setPrefs={vi.fn()}
      onNew={vi.fn()} onSearch={vi.fn()} onCustomize={vi.fn()} onSettings={vi.fn()} onSelect={vi.fn()} onFork={vi.fn()} onPin={vi.fn()} onArchive={vi.fn()} onDelete={vi.fn()} onExport={vi.fn()}
      folders={[FOLDERS[0]]} currentFolderId="a" />));
    render();
    expect(all(".dk-thread")).toHaveLength(FOLDER_ROWS);
    const more = q(".dk-folder-more-rows")!;
    expect(more.textContent).toBe("Show 4 more");
    act(() => more.click());
    expect(all(".dk-thread")).toHaveLength(FOLDER_ROWS + 4);
    expect(q(".dk-folder-more-rows")).toBeNull();
    // A fresh mount shows the first rows plus only the open session, not the whole group.
    act(() => root.unmount());
    root = createRoot(container);
    render(`m${FOLDER_ROWS + 2}`);
    expect(all(".dk-thread")).toHaveLength(FOLDER_ROWS + 1);
    expect(all(".dk-thread[aria-current=true]")).toHaveLength(1);
    expect(q(".dk-folder-more-rows")?.textContent).toBe("Show 3 more");
  });

  it("marks the sidebar busy and the clicked row while switching", () => {
    const onSelect = vi.fn();
    mount({ onSelect });
    act(() => root.render(<Harness onSelect={onSelect} switching />));
    act(() => all(".dk-thread")[2].click());
    expect(q(".dk-sidebar")?.getAttribute("aria-busy")).toBe("true");
    expect(all(".dk-thread")[2].getAttribute("aria-busy")).toBe("true");
    expect(all(".dk-thread")[0].getAttribute("aria-busy")).toBeNull();
  });
});

describe("Sidebar group-by menu", () => {
  const open = () => { act(() => q('[aria-label="Filter and sort"]')!.click()); openMenuPath(["Group by"]); };
  const radios = () => [...document.querySelectorAll<HTMLElement>("[role='menuitemradio']")].map(el => [el.querySelector(".dk-menu-text")?.textContent, el.getAttribute("aria-checked")]);

  it("lists Folder, Date, Status, None with Folder checked by default", () => {
    mount();
    open();
    expect(radios().slice(0, 4)).toEqual([["Folder", "true"], ["Date", "false"], ["Status", "false"], ["None", "false"]]);
  });

  it("switches to Date buckets and back, persisting the choice in the prefs", () => {
    const log: SidebarPrefs[] = [];
    mount({ log });
    open();
    act(() => menuRow("Date")!.click());
    expect(log[log.length - 1].groupBy).toBe("date");
    expect(all(".dk-folder-head")).toHaveLength(0);
    expect(q(".dk-group-label")?.textContent).toContain("Today");
    open();
    act(() => menuRow("Folder")!.click());
    expect(all(".dk-folder-head")).toHaveLength(3);
  });

  it("shows a folder chip on rows when not grouped by folder", () => {
    mount({ initial: { groupBy: "none" } });
    expect(all(".dk-thread-chip").map(el => el.textContent)).toEqual(["alpha", "alpha", "beta", "No folder"]);
  });

  it("hides the Folder option and falls back to Date without a folder table (VS Code)", () => {
    mount({ folders: undefined, currentFolderId: undefined });
    open();
    expect(radios().slice(0, 3)).toEqual([["Date", "true"], ["Status", "false"], ["None", "false"]]);
    expect(all(".dk-folder-head")).toHaveLength(0);
    expect(all(".dk-thread-chip")).toHaveLength(0);
  });
});

describe("useFolderSwitch", () => {
  function Probe({ onChoose, onClose }: { onChoose(path?: string): void; onClose?(): void }) {
    const switcher = useFolderSwitch(onChoose, { hasFolder: true, onCloseFolder: onClose });
    return <div><button onClick={() => switcher.request("C:\\work\\app")}>open</button><button onClick={switcher.requestClose}>close</button>{switcher.dialog}</div>;
  }

  it("switches immediately: no dialog, nothing about restarting", () => {
    const choose = vi.fn();
    const close = vi.fn();
    act(() => root.render(<Probe onChoose={choose} onClose={close} />));
    const [open, closeButton] = all("button");
    act(() => open.click());
    expect(choose).toHaveBeenCalledWith("C:\\work\\app");
    act(() => closeButton.click());
    expect(close).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.body.textContent).not.toMatch(/restart/i);
  });
});
