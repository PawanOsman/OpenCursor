/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The view mounts before xterm.js has arrived: it shows a status, keeps the shell's output, and attaches when the bundle is here.
// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DesktopApi } from "../../../shared/desktopApi";
import { DEFAULT_TERMINAL_SETTINGS, type TerminalTab } from "./terminalModel";
import type { XtermModule } from "./xtermLoader";

const loader = vi.hoisted(() => ({
  loaded: undefined as unknown,
  pending: [] as { resolve(module: unknown): void; reject(error: Error): void }[],
}));
vi.mock("./xtermLoader", () => ({
  loadedXterm: () => loader.loaded,
  loadXterm: () => new Promise((resolve, reject) => { loader.pending.push({ resolve, reject }); }),
}));

import { TerminalView } from "./TerminalView";

const terminals: FakeTerminal[] = [];
class FakeTerminal {
  cols = 80; rows = 24;
  options: Record<string, unknown> = {};
  written: string[] = [];
  disposed = false;
  element?: HTMLElement;
  constructor(options: Record<string, unknown>) { this.options = { ...options }; terminals.push(this); }
  loadAddon() {}
  open(element: HTMLElement) { this.element = element; const screen = document.createElement("div"); screen.className = "xterm"; element.append(screen); }
  write(data: string, done?: () => void) { this.written.push(data); done?.(); }
  onData() { return { dispose() {} }; }
  onSelectionChange() { return { dispose() {} }; }
  attachCustomKeyEventHandler() {}
  resize() {}
  focus() {}
  clear() {}
  selectAll() {}
  getSelection() { return ""; }
  hasSelection() { return false; }
  clearSelection() {}
  dispose() { this.disposed = true; }
}
class FakeFit { proposeDimensions() { return { cols: 80, rows: 24 }; } }
const fakeXterm = { Terminal: FakeTerminal, FitAddon: FakeFit } as unknown as XtermModule;

let container: HTMLDivElement;
let root: Root;
let emit: (event: { id: string; data: string }) => void;
let ack: ReturnType<typeof vi.fn>;
let attach: ReturnType<typeof vi.fn>;
let register: ReturnType<typeof vi.fn<(id: string, handle: unknown) => void>>;
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
const tab = (over: Partial<TerminalTab> = {}): TerminalTab => ({ id: "t1", title: "pwsh", profile: "pwsh", alive: true, replay: false, ...over } as TerminalTab);
const view = (over: Partial<TerminalTab> = {}) => (
  <TerminalView tab={tab(over)} active visible settings={DEFAULT_TERMINAL_SETTINGS} register={register} onRestart={vi.fn()} onCloseTab={vi.fn()} />
);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  loader.loaded = undefined;
  loader.pending.length = 0;
  terminals.length = 0;
  const listeners = new Set<(event: { id: string; data: string }) => void>();
  emit = event => { for (const listener of [...listeners]) listener(event); };
  ack = vi.fn();
  attach = vi.fn(async () => ({ buffer: "REPLAY" }));
  register = vi.fn<(id: string, handle: unknown) => void>();
  (window as unknown as { desktop: unknown }).desktop = {
    system: { copyText: vi.fn(async () => undefined), edit: vi.fn(async () => undefined) },
    terminal: {
      onData: (listener: (event: { id: string; data: string }) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      ack, attach, write: vi.fn(), resize: vi.fn(),
    },
  } as unknown as DesktopApi;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); delete (window as unknown as { desktop?: unknown }).desktop; });

it("shows a status until xterm.js arrives, then attaches and writes the output it kept, in order", async () => {
  await act(async () => root.render(view()));
  expect(loader.pending).toHaveLength(1);
  expect(container.querySelector('[data-term-load="pending"]')?.getAttribute("role")).toBe("status");
  expect(container.querySelector<HTMLElement>(".dk-term-host")!.style.display).toBe("none");
  expect(terminals).toHaveLength(0);
  act(() => { emit({ id: "t1", data: "one" }); emit({ id: "other", data: "not mine" }); emit({ id: "t1", data: "two" }); });
  expect(ack).not.toHaveBeenCalled();

  await act(async () => { loader.pending[0].resolve(fakeXterm); });
  await flush();
  expect(container.querySelector("[data-term-load]")).toBeNull();
  expect(container.querySelector<HTMLElement>(".dk-term-host")!.style.display).toBe("");
  expect(container.querySelector(".dk-term-host .xterm")).not.toBeNull();
  expect(terminals).toHaveLength(1);
  expect(terminals[0].written).toEqual(["one", "two"]);
  expect(register).toHaveBeenCalledWith("t1", expect.objectContaining({ focus: expect.any(Function) }));
  act(() => { emit({ id: "t1", data: "three" }); });
  expect(terminals[0].written).toEqual(["one", "two", "three"]);
  expect(attach).not.toHaveBeenCalled();
});

it("attaches in the first render when xterm.js is already loaded", async () => {
  loader.loaded = fakeXterm;
  await act(async () => root.render(view()));
  expect(loader.pending).toHaveLength(0);
  expect(container.querySelector("[data-term-load]")).toBeNull();
  expect(terminals).toHaveLength(1);
});

it("a re-attached terminal drops what arrived while loading, because the replay contains it", async () => {
  await act(async () => root.render(view({ replay: true })));
  act(() => { emit({ id: "t1", data: "already in the replay" }); });
  await act(async () => { loader.pending[0].resolve(fakeXterm); });
  await flush();
  expect(attach).toHaveBeenCalledWith({ id: "t1", cols: 80, rows: 24 });
  expect(terminals[0].written).toEqual(["REPLAY"]);
  act(() => { emit({ id: "t1", data: "after" }); });
  expect(terminals[0].written).toEqual(["REPLAY", "after"]);
});

it("says so when xterm.js cannot be loaded, and Try again loads it", async () => {
  await act(async () => root.render(view()));
  await act(async () => { loader.pending[0].reject(new Error("The terminal bundle could not be loaded.")); });
  const failed = container.querySelector('[data-term-load="failed"]')!;
  expect(failed.getAttribute("role")).toBe("alert");
  expect(failed.textContent).toContain("The terminal could not be loaded.");
  expect(failed.textContent).toContain("The terminal bundle could not be loaded.");
  expect(terminals).toHaveLength(0);
  act(() => { emit({ id: "t1", data: "kept" }); });

  await act(async () => { failed.querySelector("button")!.click(); });
  expect(loader.pending).toHaveLength(2);
  expect(container.querySelector('[data-term-load="pending"]')).not.toBeNull();
  await act(async () => { loader.pending[1].reject(new Error("still missing")); });
  expect(container.querySelector('[data-term-load="failed"]')!.textContent).toContain("still missing");

  await act(async () => { container.querySelector<HTMLButtonElement>('[data-term-load="failed"] button')!.click(); });
  await act(async () => { loader.pending[2].resolve(fakeXterm); });
  await flush();
  expect(container.querySelector("[data-term-load]")).toBeNull();
  expect(terminals[0].written).toEqual(["kept"]);
});

it("acknowledges output it never showed when the view goes away before xterm.js arrives", async () => {
  await act(async () => root.render(view()));
  act(() => { emit({ id: "t1", data: "12345" }); emit({ id: "t1", data: "678" }); });
  act(() => root.render(<div />));
  expect(ack).toHaveBeenCalledTimes(1);
  expect(ack).toHaveBeenCalledWith("t1", 8);
  // A late arrival must not build a terminal for a view that is gone.
  await act(async () => { loader.pending[0].resolve(fakeXterm); });
  await flush();
  expect(terminals).toHaveLength(0);
});
