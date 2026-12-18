/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The window frame renders on every streamed frame of the chat. Its sidebar, chrome buttons, title row and dock do
// not depend on the transcript: each is memoised and must be handed the same props from one frame to the next.
// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopLayoutProps } from "../desktop/types";
import type { Turn } from "../types";

const renders = vi.hoisted(() => ({ sidebar: 0, title: 0, lead: 0, dock: 0, files: 0, tasks: 0 }));
// Stand-ins memoised like the real parts: they render again exactly when a prop changes identity.
vi.mock("../desktop/shell/Sidebar", async (original) => {
  const react = await import("react");
  return { ...await original<typeof import("../desktop/shell/Sidebar")>(), Sidebar: react.memo(() => { renders.sidebar++; return <div className="dk-sidebar" />; }) };
});
vi.mock("../desktop/shell/TitleRow", async () => {
  const react = await import("react");
  return { TitleRow: react.memo((props: { runningCount: number }) => { renders.title++; return <div className="dk-title" data-running={props.runningCount} />; }) };
});
vi.mock("../desktop/shell/ChromeBar", async (original) => {
  const react = await import("react");
  const actual = await original<typeof import("../desktop/shell/ChromeBar")>();
  return { ...actual, ChromeLead: react.memo(() => { renders.lead++; return <div className="dk-chrome-lead" />; }) };
});
vi.mock("../desktop/dock/PaneDock", async () => {
  const react = await import("react");
  const { useDesktopSession, useDesktopSessionSettled } = await import("../desktop/sessionContext");
  // Two panes: one reads only the settled part of the session, one reads the transcript.
  const Files = react.memo(() => { renders.files++; return <span data-running={String(useDesktopSessionSettled().running)} />; });
  const Tasks = react.memo(() => { renders.tasks++; return <span data-turns={useDesktopSession().turns.length} />; });
  return { PaneDock: react.memo(() => { renders.dock++; return <div className="dk-dock"><Files /><Tasks /></div>; }) };
});

let root: Root, container: HTMLDivElement;
const noop = () => {};
const actions = { reviewChange: noop, keepChange: noop, undoChange: noop, keepAll: noop, undoAll: noop, stopTask: noop, openSubagent: noop };
const pendingChanges: DesktopLayoutProps["session"]["pendingChanges"] = [];
const session = (turns: Turn[], extra: Partial<DesktopLayoutProps["session"]> = {}): DesktopLayoutProps["session"] =>
  ({ conversationId: "A", root: "C:\\proj", running: true, turns, pendingChanges, usedTokens: 1000, contextTotal: 128_000, actions, ...extra });
const running = (callId: string): Turn => ({ role: "assistant", blocks: [{ kind: "tool", callId, name: "Shell", input: { command: "sleep" }, status: "running" }] });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try { localStorage.clear(); } catch { /* ignore */ }
  for (const key of Object.keys(renders) as (keyof typeof renders)[]) renders[key] = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe("DesktopLayout across streamed frames", () => {
  it("renders nothing but the chat, the details rail and the panes that read the transcript", async () => {
    const { DesktopLayout } = await import("./DesktopLayout");
    // What <App> keeps stable (see App.frames.test.tsx): everything except `chat` and `session`.
    const stable: Omit<DesktopLayoutProps, "chat" | "session"> = {
      environment: { workspace: "C:\\proj", branch: "main", platform: "win32" },
      conversations: [{ id: "A", title: "First task", updatedAt: Date.now() }], activeId: "A", runningIds: new Set(["A"]), title: "First task",
      titleMenu: <button aria-label="More" />,
      onNew: vi.fn(), onSelect: vi.fn(), onSearch: vi.fn(), onSettings: vi.fn(), onCustomize: vi.fn(), onFork: vi.fn(), onPin: vi.fn(), onArchive: vi.fn(), onDelete: vi.fn(), onExport: vi.fn(),
      onChooseFolder: vi.fn(), onCloseFolder: vi.fn(), onNewInFolder: vi.fn(), onFolderAction: vi.fn(), onNewWorktree: vi.fn(),
    };
    const frame = (turns: Turn[], n: number) => act(() => root.render(<DesktopLayout {...stable} session={session(turns)} chat={<div data-frame={n} />} />));
    const first = [running("a")];
    frame(first, 0);
    const mounted = { ...renders };
    expect(mounted).toMatchObject({ sidebar: 1, title: 1, lead: 1, dock: 1, files: 1, tasks: 1 });
    expect(container.querySelector(".dk-title")?.getAttribute("data-running")).toBe("1");

    // Text streaming into the same turn: the transcript array is new on every frame, the tasks are the same.
    for (let n = 1; n <= 25; n++) frame([{ ...first[0] }], n);
    expect(container.querySelector("[data-frame]")?.getAttribute("data-frame")).toBe("25");
    expect(renders.sidebar).toBe(mounted.sidebar);
    expect(renders.title).toBe(mounted.title);
    expect(renders.lead).toBe(mounted.lead);
    expect(renders.dock).toBe(mounted.dock);
    expect(renders.files).toBe(mounted.files);
    // The pane that shows the transcript follows it.
    expect(renders.tasks).toBe(mounted.tasks + 25);

    // A second task starts: the title row's badge changes, so it renders once; the sidebar still does not.
    frame([first[0], running("b")], 26);
    expect(container.querySelector(".dk-title")?.getAttribute("data-running")).toBe("2");
    expect(renders.title).toBe(mounted.title + 1);
    expect(renders.sidebar).toBe(mounted.sidebar);
    expect(renders.files).toBe(mounted.files);
  });

  it("still tells the settled panes when the run ends", async () => {
    const { DesktopLayout } = await import("./DesktopLayout");
    const stable = {
      environment: { workspace: "C:\\proj" }, conversations: [], activeId: "A", runningIds: new Set<string>(), title: "T", titleMenu: null,
      onNew: noop, onSelect: noop, onSearch: noop, onSettings: noop, onCustomize: noop, onFork: noop, onPin: noop, onArchive: noop, onDelete: noop, onExport: noop,
      onChooseFolder: noop, onNewWorktree: noop, chat: null,
    } satisfies Omit<DesktopLayoutProps, "session">;
    const turns: Turn[] = [];
    act(() => root.render(<DesktopLayout {...stable} session={session(turns)} />));
    expect(container.querySelector("[data-running]:not(.dk-title)")?.getAttribute("data-running")).toBe("true");
    const before = renders.files;
    act(() => root.render(<DesktopLayout {...stable} session={session(turns, { running: false })} />));
    expect(renders.files).toBe(before + 1);
    expect(container.querySelector(".dk-dock [data-running]")?.getAttribute("data-running")).toBe("false");
  });

  it("exports the frame's parts memoised", async () => {
    const memo = Symbol.for("react.memo");
    const type = (component: unknown) => (component as { $$typeof?: symbol }).$$typeof;
    expect(type((await vi.importActual<typeof import("../desktop/shell/Sidebar")>("../desktop/shell/Sidebar")).Sidebar)).toBe(memo);
    expect(type((await vi.importActual<typeof import("../desktop/shell/TitleRow")>("../desktop/shell/TitleRow")).TitleRow)).toBe(memo);
    expect(type((await vi.importActual<typeof import("../desktop/shell/ChromeBar")>("../desktop/shell/ChromeBar")).ChromeLead)).toBe(memo);
  });
});
