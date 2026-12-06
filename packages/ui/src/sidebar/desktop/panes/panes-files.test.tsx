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
import type { DesktopApi, FsEntry } from "../../../shared/desktopApi";
import { DesktopSessionContext } from "../sessionContext";
import type { DesktopSessionData, PaneProps } from "../types";
import { ChangesPane } from "./ChangesPane";
import { FilesPane } from "./FilesPane";
import { TasksPane } from "./TasksPane";

const file = (path: string, size = 10): FsEntry => ({ name: path.split("/").pop()!, path, dir: false, size });
const folder = (path: string): FsEntry => ({ name: path.split("/").pop()!, path, dir: true, size: 0 });

const paneProps = (overrides: Partial<PaneProps> = {}): PaneProps => ({
  root: "C:\\work\\app", expanded: false, visible: true,
  onExpand: vi.fn(), onClose: vi.fn(), onOpenPane: vi.fn(), ...overrides,
});

let container: HTMLDivElement;
let root: Root;
let desktop: { fs: Record<string, ReturnType<typeof vi.fn>>; git: Record<string, ReturnType<typeof vi.fn>>; system: Record<string, ReturnType<typeof vi.fn>> };

const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click(); }); await flush(); };
const text = () => container.textContent ?? "";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  desktop = {
    fs: {
      list: vi.fn(async ({ path }: { path?: string }) => ({ root: "", path: path ?? "", truncated: false, entries: path ? [file("src/a.ts"), file("src/logo.bin")] : [folder("src"), file("README.md")] })),
      read: vi.fn(async ({ path }: { path: string }) => path.endsWith(".bin")
        ? { path, size: 2048, binary: true, text: "", truncated: false }
        : { path, size: 20, binary: false, text: "const answer = 42;\nexport {};\n", truncated: false }),
      find: vi.fn(async () => ({ results: [{ path: "src/a.ts" }], truncated: false })),
      stat: vi.fn(),
    },
    git: { status: vi.fn(), diff: vi.fn(), log: vi.fn() },
    system: { copyText: vi.fn(async () => undefined), reveal: vi.fn(async () => undefined) },
  };
  (window as unknown as { desktop: unknown }).desktop = desktop as unknown as DesktopApi;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete (window as unknown as { desktop?: unknown }).desktop;
  try { localStorage.clear(); } catch { /* storage unavailable */ }
  vi.unstubAllGlobals();
});

describe("FilesPane", () => {
  it("lists the folder, expands folders lazily and shows a file with line numbers", async () => {
    await act(async () => root.render(<FilesPane {...paneProps()} />));
    await flush();
    expect(desktop.fs.list).toHaveBeenCalledWith({ root: "C:\\work\\app", path: "" });
    const items = () => [...container.querySelectorAll('[role="treeitem"]')];
    expect(items().map(i => i.textContent)).toEqual(["src", "README.md"]);

    await click(items()[0]);
    expect(desktop.fs.list).toHaveBeenCalledWith({ root: "C:\\work\\app", path: "src" });
    expect(items().map(i => i.textContent)).toEqual(["src", "a.ts", "logo.bin", "README.md"]);

    await click(items()[1]);
    expect(desktop.fs.read).toHaveBeenCalledWith({ root: "C:\\work\\app", path: "src/a.ts" });
    expect(container.querySelector(".dk-code")).toBeTruthy();
    expect(container.querySelectorAll(".dk-code-line")).toHaveLength(2);
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("a.ts");
  });

  it("explains binary files instead of rendering them", async () => {
    await act(async () => root.render(<FilesPane {...paneProps({ request: { nonce: 9001, arg: { kind: "file", path: "C:\\work\\app\\src\\logo.bin" } } })} />));
    await flush();
    expect(desktop.fs.read).toHaveBeenCalledWith({ root: "C:\\work\\app", path: "src/logo.bin" });
    expect(text()).toContain("Binary file (2 KiB)");
    expect(container.querySelector(".dk-code")).toBeNull();
  });

  it("shows read errors and the unreachable-folder state", async () => {
    desktop.fs.list.mockRejectedValueOnce(new Error("[BAD_ROOT] gone"));
    await act(async () => root.render(<FilesPane {...paneProps()} />));
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("couldn\u2019t be reached");
  });

  it("asks for a folder when none is chosen", async () => {
    await act(async () => root.render(<FilesPane {...paneProps({ root: undefined })} />));
    expect(text()).toContain("No folder open");
    expect(text()).toContain("keep chatting without one");
    expect(desktop.fs.list).not.toHaveBeenCalled();
  });

  it("searches by name through fs.find with the files scope", async () => {
    vi.useFakeTimers();
    try {
      await act(async () => root.render(<FilesPane {...paneProps()} />));
      const input = container.querySelector<HTMLInputElement>('input[aria-label^="Filter files"]')!;
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        setter.call(input, "?answer");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => { vi.advanceTimersByTime(250); });
      expect(desktop.fs.find).toHaveBeenCalledWith({ root: "C:\\work\\app", query: "answer", content: true, scope: "files" });
    } finally {
      vi.useRealTimers();
    }
  });
});

const session = (overrides: Partial<DesktopSessionData> = {}): DesktopSessionData => ({
  conversationId: "c1", root: "C:\\work\\app", running: false, turns: [], pendingChanges: [], usedTokens: 0, contextTotal: 0,
  actions: { reviewChange: vi.fn(), keepChange: vi.fn(), undoChange: vi.fn(), keepAll: vi.fn(), undoAll: vi.fn(), stopTask: vi.fn(), openSubagent: vi.fn() },
  ...overrides,
});

describe("ChangesPane", () => {
  it("lists git changes with lazily loaded diffs and the agent's pending edits", async () => {
    desktop.git.status.mockResolvedValue({ repo: true, branch: "main", files: [{ path: "src/a.ts", status: "modified", added: 1, removed: 1 }] });
    desktop.git.diff.mockResolvedValue({ truncated: false, diff: "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n" });
    const data = session({ pendingChanges: [{ path: "C:\\work\\app\\src\\a.ts", existedBefore: true, added: 1, removed: 1 }] });
    const onOpenPane = vi.fn();
    await act(async () => root.render(<DesktopSessionContext.Provider value={data}><ChangesPane {...paneProps({ onOpenPane })} /></DesktopSessionContext.Provider>));
    await flush();
    expect(text()).toContain("Awaiting review");
    expect(text()).toContain("1 changed file");
    expect(desktop.git.diff).toHaveBeenCalledWith({ root: "C:\\work\\app", path: "src/a.ts" });
    expect(container.querySelectorAll(".dk-diff-line")).toHaveLength(2);

    await click([...container.querySelectorAll("button")].find(b => b.textContent === "Keep all"));
    expect(data.actions.keepAll).toHaveBeenCalled();
    await click(container.querySelector('button[aria-label="Undo a.ts"]'));
    expect(data.actions.undoChange).toHaveBeenCalledWith("C:\\work\\app\\src\\a.ts");
    await click(container.querySelector('button[aria-label="Open a.ts in Files"]'));
    expect(onOpenPane).toHaveBeenCalledWith("files", { kind: "file", path: "src/a.ts" });
  });

  it("says when the folder is not a repository and when nothing changed", async () => {
    desktop.git.status.mockResolvedValue({ repo: false, files: [] });
    await act(async () => root.render(<ChangesPane {...paneProps()} />));
    await flush();
    expect(text()).toContain("Changes need a Git repository");
    desktop.git.status.mockResolvedValue({ repo: true, files: [] });
    await act(async () => root.render(<ChangesPane {...paneProps({ root: "C:\\work\\other" })} />));
    await flush();
    expect(text()).toContain("No changes");
  });

  it("runs one more status read when a refresh arrives while another is in flight, and re-reads diffs only when something changed", async () => {
    const DIFF = ["diff --git a/src/a.ts b/src/a.ts", "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1 +1 @@", "-old", "+new", ""].join(String.fromCharCode(10));
    const file = { path: "src/a.ts", status: "modified", added: 1, removed: 0 };
    let release!: (value: unknown) => void;
    desktop.git.status.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    desktop.git.status.mockResolvedValue({ repo: true, branch: "main", files: [file] });
    desktop.git.diff.mockResolvedValue({ truncated: false, diff: DIFF });
    await act(async () => root.render(<ChangesPane {...paneProps()} />));
    await flush();
    expect(desktop.git.status).toHaveBeenCalledTimes(1);
    // The agent settles something while the first read is still running: it must not be dropped.
    await click(container.querySelector('button[aria-label="Refresh changes"]'));
    expect(desktop.git.status).toHaveBeenCalledTimes(1);
    await act(async () => release({ repo: true, branch: "main", files: [file] }));
    await flush();
    expect(desktop.git.status).toHaveBeenCalledTimes(2);
    const diffCalls = desktop.git.diff.mock.calls.length;
    expect(diffCalls).toBeGreaterThan(0);
    // Same status again (window focus): nothing to re-read.
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await flush();
    expect(desktop.git.status).toHaveBeenCalledTimes(3);
    expect(desktop.git.diff.mock.calls.length).toBe(diffCalls);
  });

  it("reports a failing git call with a retry", async () => {
    desktop.git.status.mockRejectedValue(new Error("[GIT_FAILED] boom"));
    await act(async () => root.render(<ChangesPane {...paneProps()} />));
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("boom");
  });
});

describe("TasksPane", () => {
  it("shows running tasks with Stop, and finished ones that can be cleared", async () => {
    const data = session({
      turns: [{ role: "assistant", blocks: [
        { kind: "tool", callId: "s1", name: "Shell", input: { command: "npm run dev" }, status: "running", startedAt: Date.now() - 65_000 },
        { kind: "tool", callId: "t1", name: "Task", input: { description: "Explore" }, status: "completed", subStatus: "finished" },
      ] }],
    });
    await act(async () => root.render(<DesktopSessionContext.Provider value={data}><TasksPane {...paneProps()} /></DesktopSessionContext.Provider>));
    expect(text()).toContain("npm run dev");
    expect(text()).toContain("Running (1)");
    expect(text()).toContain("Finished (1)");
    await click(container.querySelector('button[aria-label="Stop npm run dev"]'));
    expect(data.actions.stopTask).toHaveBeenCalledWith("s1");
    await click([...container.querySelectorAll("button")].find(b => b.textContent === "View transcript"));
    expect(data.actions.openSubagent).toHaveBeenCalledWith("t1");
    await click([...container.querySelectorAll("button")].find(b => b.textContent === "Clear finished"));
    expect(text()).not.toContain("Finished (");
  });

  it("has an empty state", async () => {
    await act(async () => root.render(<TasksPane {...paneProps()} />));
    expect(text()).toContain("No background tasks");
  });
});
