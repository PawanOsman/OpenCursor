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
import { ComputerBanner } from "./ComputerBanner";
import type { ComputerRuntimeState, DesktopComputerApi } from "../../../shared/desktopApi";

let root: Root;
let container: HTMLDivElement;
let listener: ((state: ComputerRuntimeState) => void) | undefined;
const off = vi.fn();

function fakeApi(initial: ComputerRuntimeState): DesktopComputerApi & { stop: ReturnType<typeof vi.fn> } {
  return {
    state: vi.fn(async () => initial),
    stop: vi.fn(async () => undefined),
    onState: vi.fn((fn) => { listener = fn; return off; }),
    displays: vi.fn(async () => []),
    onDisplays: vi.fn(() => off),
  };
}
async function mount(api?: DesktopComputerApi) { await act(async () => root.render(<ComputerBanner api={api} />)); }
const push = (state: ComputerRuntimeState) => act(() => listener?.(state));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  listener = undefined; off.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("ComputerBanner", () => {
  it("renders nothing without an API or while idle", async () => {
    await mount(undefined);
    expect(container.innerHTML).toBe("");
    await mount(fakeApi({ controlling: false, stopped: false }));
    expect(container.innerHTML).toBe("");
  });

  it("shows the control banner with the activity and the shortcut, and Stop calls the API", async () => {
    const api = fakeApi({ controlling: true, stopped: false, label: "Click (10, 20)", shortcut: "Ctrl+Alt+Shift+Backspace" });
    await mount(api);
    const banner = container.querySelector('[role="status"]')!;
    expect(banner.textContent).toContain("OpenCursor is controlling your computer - Click (10, 20)");
    expect(banner.textContent).toContain("Ctrl+Alt+Shift+Backspace");
    act(() => container.querySelector<HTMLButtonElement>(".dk-computer-stop")!.click());
    expect(api.stop).toHaveBeenCalledTimes(1);
  });

  it("follows live state updates", async () => {
    await mount(fakeApi({ controlling: false, stopped: false }));
    push({ controlling: true, stopped: false });
    expect(container.querySelector(".dk-computer-banner")).toBeTruthy();
    push({ controlling: false, stopped: false });
    expect(container.innerHTML).toBe("");
  });

  it("flashes a short notice after an emergency stop and then disappears", async () => {
    await mount(fakeApi({ controlling: true, stopped: false }));
    push({ controlling: false, stopped: true });
    expect(container.querySelector(".dk-computer-banner.stopped")?.textContent).toContain("Computer control stopped");
    act(() => { vi.advanceTimersByTime(4100); });
    expect(container.innerHTML).toBe("");
  });

  it("unsubscribes on unmount", async () => {
    await mount(fakeApi({ controlling: false, stopped: false }));
    act(() => root.unmount());
    expect(off).toHaveBeenCalled();
    root = createRoot(container);
  });
});
