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
import { resetRequests } from "./requests";
import { TerminalPane } from "./TerminalPane";

vi.mock("./TerminalView", () => ({ TerminalView: () => null, readTerminalTheme: () => ({}) }));

let container: HTMLDivElement;
let root: Root;
let create: ReturnType<typeof vi.fn>;
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const hostInfo = { id: "h1", title: "me@box", profile: "ssh:saved:1", hostId: "saved:1", cwd: "C:\Users\me", cols: 80, rows: 24, alive: true, createdAt: 1 };
const noFolder = (request?: PaneProps["request"]): PaneProps => ({ root: undefined, expanded: false, visible: true, onExpand: vi.fn(), onClose: vi.fn(), onOpenPane: vi.fn(), request });

beforeEach(() => {
  resetRequests();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  create = vi.fn(async () => hostInfo);
  (window as unknown as { desktop: unknown }).desktop = {
    state: vi.fn(async () => ({ platform: "win32", elevated: false })),
    terminal: { list: vi.fn(async () => []), profiles: vi.fn(async () => []), create, kill: vi.fn(async () => undefined), onExit: vi.fn(() => () => {}) },
  } as unknown as DesktopApi;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe("Host terminal (no folder)", () => {
  it("opens a shell on the host without any folder when the request names a host", async () => {
    await act(async () => root.render(<TerminalPane {...noFolder()} />));
    await flush();
    expect(create).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Open a folder"); // plain terminals still need a folder
    await act(async () => root.render(<TerminalPane {...noFolder({ nonce: 1, arg: { kind: "terminal", hostId: "saved:1" } })} />));
    await flush();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({ hostId: "saved:1", cols: 80, rows: 24 });
    expect(container.querySelector(".dk-tab-title")?.textContent).toBe("me@box");
  });

  it("restarting an exited host terminal reconnects to the same host", async () => {
    await act(async () => root.render(<TerminalPane {...noFolder({ nonce: 1, arg: { kind: "terminal", hostId: "saved:1" } })} />));
    await flush();
    create.mockClear();
    const dkApi = (window as unknown as { desktop: { terminal: { onExit: ReturnType<typeof vi.fn> } } }).desktop;
    const onExit = dkApi.terminal.onExit.mock.calls[0][0] as (e: { id: string; exitCode: number }) => void;
    await act(async () => { onExit({ id: "h1", exitCode: 255 }); });
    await act(async () => { container.querySelector<HTMLElement>('[aria-label="Terminal settings"]')!.click(); });
    const restart = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.trim() === "Restart")!;
    expect(restart).toBeTruthy();
    await act(async () => { restart.click(); });
    await flush();
    expect(create).toHaveBeenCalledWith({ hostId: "saved:1", cols: 80, rows: 24 });
  });
  async function restartFirst(): Promise<void> {
    const dkApi = (window as unknown as { desktop: { terminal: { onExit: ReturnType<typeof vi.fn> } } }).desktop;
    const onExit = dkApi.terminal.onExit.mock.calls[0][0] as (e: { id: string; exitCode: number }) => void;
    await act(async () => { onExit({ id: "h1", exitCode: 255 }); });
    await act(async () => { container.querySelector<HTMLElement>('[aria-label="Terminal settings"]')!.click(); });
    const restart = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.trim() === "Restart")!;
    await act(async () => { restart.click(); });
    await flush();
  }

  it("restarting a host terminal stays on its own host even when a remote folder on another host is open", async () => {
    await act(async () => root.render(<TerminalPane {...noFolder({ nonce: 1, arg: { kind: "terminal", hostId: "saved:1" } })} />));
    await flush();
    create.mockClear();
    await act(async () => root.render(<TerminalPane {...noFolder({ nonce: 1, arg: { kind: "terminal", hostId: "saved:1" } })} root="ssh://cfg:other/srv/app" />));
    await restartFirst();
    expect(create).toHaveBeenCalledWith({ hostId: "saved:1", cols: 80, rows: 24 });
  });

  it("restarting a remote-folder terminal never turns into a host terminal after the workspace became local", async () => {
    create.mockImplementation(async () => ({ ...hostInfo, hostId: undefined, profile: "ssh:cfg:other", cwd: "C:\Users\me" }));
    await act(async () => root.render(<TerminalPane {...noFolder()} root="ssh://cfg:other/srv/app" />));
    await flush();
    await act(async () => { container.querySelector<HTMLElement>('[aria-label="New terminal"]')?.click(); });
    await flush();
    create.mockClear();
    await act(async () => root.render(<TerminalPane {...noFolder()} root="C:/proj" />));
    await restartFirst();
    expect(create).toHaveBeenCalledTimes(1);
    const arg = create.mock.calls[0][0] as { hostId?: string; root?: string; profile?: string };
    expect(arg.hostId).toBeUndefined();
    expect(arg.root).toBe("C:/proj");
  });
});
