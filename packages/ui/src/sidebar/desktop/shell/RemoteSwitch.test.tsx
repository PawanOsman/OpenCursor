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
import type { DesktopRemoteApi, DesktopRemoteState } from "../../../shared/desktopApi";
import { RemoteSwitch, remoteTitle } from "./RemoteSwitch";

let root: Root;
let container: HTMLDivElement;

function fakeRemote(initial: DesktopRemoteState) {
  let current = initial;
  const api = {
    state: vi.fn(async () => current),
    set: vi.fn(async (on: boolean): Promise<DesktopRemoteState> => (current = on ? { on: true, phase: "public" } : { on: false, phase: "off" })),
    copyLink: vi.fn(async () => ({ kind: "public" as const })),
  } satisfies DesktopRemoteApi;
  return { api, set: (next: DesktopRemoteState) => { current = next; } };
}
async function mount(desktop: object | undefined) {
  vi.stubGlobal("desktop", desktop);
  (window as unknown as { desktop?: object }).desktop = desktop;
  await act(async () => root.render(<RemoteSwitch />));
  await act(async () => { await Promise.resolve(); });
}
const switchInput = () => container.querySelector<HTMLInputElement>('input[role="switch"]');
const copyButton = () => container.querySelector<HTMLButtonElement>('[data-dk="remote-copy"]');

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); delete (window as unknown as { desktop?: object }).desktop; vi.unstubAllGlobals(); });

describe("title bar remote access switch", () => {
  it("is absent without the desktop API and in a browser view", async () => {
    await mount(undefined);
    expect(container.innerHTML).toBe("");
    await mount({ web: true, remote: fakeRemote({ on: false, phase: "off" }).api });
    expect(container.innerHTML).toBe("");
  });

  it("turning it on asks for web access and the tunnel together, then offers the copy button", async () => {
    const { api } = fakeRemote({ on: false, phase: "off" });
    await mount({ remote: api });
    expect(switchInput()!.checked).toBe(false);
    expect(copyButton()).toBeNull();
    await act(async () => { switchInput()!.click(); });
    expect(api.set).toHaveBeenCalledWith(true);
    expect(switchInput()!.checked).toBe(true);
    expect(copyButton()).not.toBeNull();
    expect(copyButton()!.disabled).toBe(false);
  });

  it("turning it off hides the copy button again", async () => {
    const { api } = fakeRemote({ on: true, phase: "public" });
    await mount({ remote: api });
    await act(async () => { switchInput()!.click(); });
    expect(api.set).toHaveBeenCalledWith(false);
    expect(copyButton()).toBeNull();
  });

  it("copies the sign-in link through the host and says so", async () => {
    const { api } = fakeRemote({ on: true, phase: "public" });
    await mount({ remote: api });
    await act(async () => { copyButton()!.click(); });
    expect(api.copyLink).toHaveBeenCalledTimes(1);
    expect(copyButton()!.title).toBe("Copied");
    expect(container.querySelector('[role="status"]')!.textContent).toContain("copied");
  });

  it("keeps the copy button disabled until something is served", async () => {
    await mount({ remote: fakeRemote({ on: true, phase: "starting" }).api });
    expect(copyButton()!.disabled).toBe(true);
  });

  it("shows why it could not turn on, and leaves the switch where it was", async () => {
    const { api } = fakeRemote({ on: false, phase: "off" });
    api.set.mockRejectedValueOnce(new Error("[INTERNAL] Web access is not available."));
    await mount({ remote: api });
    await act(async () => { switchInput()!.click(); });
    expect(switchInput()!.checked).toBe(false);
    expect(container.querySelector('[role="status"]')!.textContent).toBe("Web access is not available.");
  });

  it("explains each state when hovered", () => {
    expect(remoteTitle({ on: true, phase: "local", error: "cloudflared is not installed." })).toBe("Remote access is on for this computer only: cloudflared is not installed.");
    expect(remoteTitle({ on: true, phase: "error", error: "Port 4317 is already in use. Choose another port." })).toContain("4317");
    expect(remoteTitle({ on: false, phase: "off" })).toContain("off");
  });
});
