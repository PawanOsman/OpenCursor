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
import type { DesktopLayoutProps, DesktopUi } from "./desktop/types";

vi.mock("../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));
vi.mock("./components/Composer", () => ({
  KIND_SVG: {}, applyFileIconTo: vi.fn(),
  Composer: () => <div data-testid="composer" />,
}));

let root: Root, container: HTMLDivElement;
let layoutProps: DesktopLayoutProps | undefined;
let post: ReturnType<typeof vi.fn>;
const ui: DesktopUi = {
  Layout: (props) => { layoutProps = props; return <div data-testid="layout">{props.chat}</div>; },
  EnvPills: () => <div data-testid="env-pills" />,
};
const FOLDERS = [
  { id: "c:/work/a", kind: "folder", path: "C:\work\a", name: "a", current: true, count: 1, lastActivityAt: 2 },
  { id: "c:/work/b", kind: "folder", path: "C:\work\b", name: "b", current: false, count: 1, lastActivityAt: 1 },
  { id: "none", kind: "none", name: "No folder", current: false, count: 1, lastActivityAt: 1 },
];
const LIST = [
  { id: "A", title: "Task A", updatedAt: 2, folderId: "c:/work/a" },
  { id: "B", title: "Task B", updatedAt: 1, folderId: "c:/work/b" },
  { id: "N", title: "Task N", updatedAt: 1, folderId: "none" },
];

async function mount() {
  vi.resetModules();
  document.documentElement.dataset.host = "desktop";
  const { App } = await import("./App");
  post = ((await import("../shared/vscode")).vscode.postMessage) as unknown as ReturnType<typeof vi.fn>;
  await act(async () => root.render(<App desktop={{ environment: { workspace: "C:\work\a" }, onChooseFolder: vi.fn(), ui }} />));
}
function message(data: unknown) { act(() => window.dispatchEvent(new MessageEvent("message", { data }))); }
function initial(extra: Record<string, unknown> = {}) {
  message({ type: "initialState", activeId: "A", mode: "ask", selectedModel: "m", turns: [{ role: "user", text: "Task A" }], personas: [], activePersonaId: "default", hasProviders: true, runningConvIds: [], uiPrefs: { motion: "reduced" }, folderId: "c:/work/a", folders: FOLDERS, ...extra });
  message({ type: "conversations", list: LIST, activeId: "A", runningConvIds: [], folders: FOLDERS, currentFolderId: "c:/work/a" });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  layoutProps = undefined;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount()); container.remove();
  delete document.documentElement.dataset.host;
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("desktop app with folders", () => {
  it("hands the folder table and the current folder to the layout", async () => {
    await mount();
    initial();
    expect(layoutProps?.folders?.map(f => f.id)).toEqual(["c:/work/a", "c:/work/b", "none"]);
    expect(layoutProps?.currentFolderId).toBe("c:/work/a");
    expect(layoutProps?.conversations.map(c => c.folderId)).toEqual(["c:/work/a", "c:/work/b", "none"]);
    expect(layoutProps?.folderSwitching).toBe(false);
  });

  it("selects any session with the same selectConversation message, whatever its folder", async () => {
    await mount();
    initial();
    act(() => layoutProps!.onSelect("B"));
    expect(post).toHaveBeenCalledWith({ type: "selectConversation", id: "B" });
  });

  it("posts newConversation with the folder id and folder actions", async () => {
    await mount();
    initial();
    act(() => layoutProps!.onNewInFolder!("c:/work/b"));
    expect(post).toHaveBeenCalledWith({ type: "newConversation", folderId: "c:/work/b" });
    act(() => layoutProps!.onFolderAction!("c:/work/b", "locate"));
    expect(post).toHaveBeenCalledWith({ type: "folderAction", folderId: "c:/work/b", action: "locate" });
    act(() => layoutProps!.onNew());
    expect(post).toHaveBeenCalledWith({ type: "newConversation" });
  });

  it("locks the composer during a folder switch, then toasts the new folder and the runs elsewhere", async () => {
    vi.useFakeTimers();
    await mount();
    initial();
    message({ type: "conversations", list: LIST, activeId: "A", runningConvIds: ["N"], folders: FOLDERS, currentFolderId: "c:/work/a" });
    message({ type: "folderSwitch", phase: "start", folderId: "c:/work/b" });
    expect(layoutProps?.folderSwitching).toBe(true);
    expect(container.querySelector(".dk-chat")?.hasAttribute("data-switching")).toBe(true);
    message({ type: "folderSwitch", phase: "done", folderId: "c:/work/b" });
    expect(layoutProps?.folderSwitching).toBe(false);
    expect(container.querySelector(".dk-chat")?.hasAttribute("data-switching")).toBe(false);
    expect(container.querySelector(".dk-toast")?.textContent).toBe("Switched to b. 1 session still running in other folders.");
    act(() => { vi.advanceTimersByTime(5000); });
    expect(container.querySelector(".dk-toast")).toBeNull();
  });

  it("shows an error toast when a switch fails and unlocks", async () => {
    await mount();
    initial();
    message({ type: "folderSwitch", phase: "start", folderId: "c:/work/b" });
    message({ type: "folderSwitch", phase: "error", message: "Folder not found" });
    expect(layoutProps?.folderSwitching).toBe(false);
    expect(container.querySelector(".dk-toast.error")?.textContent).toBe("Folder not found");
  });

  it("follows a repeated initialState of the new folder (session, folder and root)", async () => {
    await mount();
    initial();
    expect(layoutProps?.session.root).toBe("C:\work\a");
    message({ type: "initialState", activeId: "B", mode: "ask", selectedModel: "m", turns: [{ role: "user", text: "Task B" }], personas: [], activePersonaId: "default", hasProviders: true, runningConvIds: [], folderId: "c:/work/b", folders: [{ ...FOLDERS[0], current: false }, { ...FOLDERS[1], current: true }, FOLDERS[2]] });
    expect(layoutProps?.activeId).toBe("B");
    expect(layoutProps?.currentFolderId).toBe("c:/work/b");
    expect(layoutProps?.session.root).toBe("C:\work\b");
  });

  it("treats a chat without a folder as folderless even while a folder is open", async () => {
    await mount();
    initial({ activeId: "N", turns: [] });
    message({ type: "conversations", list: LIST, activeId: "N", runningConvIds: [], folders: FOLDERS, currentFolderId: "c:/work/a" });
    expect(layoutProps?.session.root).toBeUndefined();
  });

  it("ignores the folder fields of the VS Code extension (none are sent)", async () => {
    await mount();
    message({ type: "conversations", list: [{ id: "A", title: "Task A", updatedAt: 2 }], activeId: "A", runningConvIds: [] });
    expect(layoutProps?.folders).toBeUndefined();
  });
});
