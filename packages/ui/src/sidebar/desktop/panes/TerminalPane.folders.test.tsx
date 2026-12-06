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
import type { PaneProps } from "../types";
import { TerminalPane } from "./TerminalPane";

vi.mock("./TerminalView", () => ({ TerminalView: () => null, readTerminalTheme: () => ({}) }));

let container: HTMLDivElement;
let root: Root;
const info = (id: string, cwd: string) => ({ id, title: "PowerShell", profile: "powershell", cwd, cols: 80, rows: 24, alive: true, createdAt: 1 });
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const props = (folder: string): PaneProps => ({ root: folder, expanded: false, visible: true, onExpand: vi.fn(), onClose: vi.fn(), onOpenPane: vi.fn() });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const desktop = {
    state: vi.fn(async () => ({ platform: "win32", elevated: false })),
    terminal: { list: vi.fn(async () => [info("t1", "C:\\work\\a"), info("t2", "C:\\work\\b")]), profiles: vi.fn(async () => []), create: vi.fn(), kill: vi.fn(), onExit: vi.fn(() => () => {}) },
  };
  (window as unknown as { desktop: unknown }).desktop = desktop as unknown as DesktopApi;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe("terminal tabs after a folder switch", () => {
  it("keep their shells and name the folder they run in when it differs from the current one", async () => {
    await act(async () => root.render(<TerminalPane {...props("C:\\work\\b")} />));
    await flush();
    const labels = [...container.querySelectorAll(".dk-tab-title")].map(el => el.textContent);
    expect(labels).toEqual(["PowerShell 1 · a", "PowerShell 2"]);
    await act(async () => root.render(<TerminalPane {...props("c:/work/a/")} />));
    expect([...container.querySelectorAll(".dk-tab-title")].map(el => el.textContent)).toEqual(["PowerShell 1", "PowerShell 2 · b"]);
  });
});
