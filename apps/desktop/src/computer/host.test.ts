/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ComputerError, DEFAULT_BLOCKED_APPS, DEFAULT_COMPUTER_USE,
  type ComputerButton, type ComputerPoint, type ComputerRect, type ComputerSize, type ComputerUseConfig, type ComputerWindowInfo,
} from "@opencursor/core/agent/computer/types";
import type { ComposePart, Frame, ScreenDisplay } from "./env";
import { createComputerHost, selectDisplay, type HostEnv } from "./host";
import { KillSwitch } from "./killSwitch";
import { INDICATOR_TITLE, type DriverState, type PlatformDriver } from "./platform";

class FakeFrame implements Frame {
  fills: ComputerRect[] = [];
  crops: ComputerRect[] = [];
  encodes: { size: ComputerSize; quality: number }[] = [];
  constructor(public width: number, public height: number, private readonly root?: FakeFrame, private readonly blank = false) {}
  crop(rect: ComputerRect): Frame { const f = new FakeFrame(rect.width, rect.height, this.root ?? this); (this.root ?? this).crops.push(rect); return f; }
  fill(rects: ComputerRect[]): Frame { (this.root ?? this).fills.push(...rects); return this; }
  encode(size: ComputerSize, quality: number) { (this.root ?? this).encodes.push({ size, quality }); return { mime: "image/jpeg" as const, base64: "QUJD", width: size.width, height: size.height }; }
  isBlank(): boolean { return this.blank; }
  sig = "sig-a";
  signature(): string { return (this.root ?? this).sig; }
}

class FakeDriver implements PlatformDriver {
  name = "fake";
  state: DriverState = { ready: true, elevated: false, dpi: true, sessionType: "win32" };
  calls: string[] = [];
  position: ComputerPoint = { x: 0, y: 0 };
  list: ComputerWindowInfo[] = [];
  under?: ComputerWindowInfo;
  password = false;
  secure = false;
  holdOpen?: Promise<void>;
  aborted = 0;
  starts = 0;
  resets = 0;
  resolveApp?: (name: string) => Promise<string>;
  async start() { this.starts++; return this.state; }
  async reset() { this.resets++; }
  async cursor() { return this.position; }
  async glide(to: ComputerPoint, ms: number) { this.calls.push(`glide ${to.x},${to.y} ${ms}`); this.position = to; }
  async button(b: ComputerButton, act: string, n = 1) { this.calls.push(`button ${b} ${act} ${n}`); }
  async drag(f: ComputerPoint, t: ComputerPoint, b: ComputerButton, ms: number) { this.calls.push(`drag ${f.x},${f.y}->${t.x},${t.y} ${b} ${ms}`); this.position = t; }
  async wheel(dx: number, dy: number) { this.calls.push(`wheel ${dx},${dy}`); }
  async type(text: string, delay: number) { this.calls.push(`type ${text} ${delay}`); }
  async keys(act: string, keys: string[]) { this.calls.push(`keys ${act} ${keys.join("+")}`); if (act === "down" && this.holdOpen) await this.holdOpen; }
  async releaseAll() { this.calls.push("releaseAll"); }
  abort() { this.aborted++; }
  windowsCalls = 0;
  fgCalls = 0;
  capture?: PlatformDriver["capture"];
  async windows() { this.windowsCalls++; return this.list; }
  async windowAt() { return this.under; }
  async foreground() { this.fgCalls++; return this.list.find(w => w.focused); }
  async focus(id: string) { this.calls.push(`focus ${id}`); return true; }
  async launch(name: string) { this.calls.push(`launch ${name}`); return name; }
  async focusedPassword() { return this.password; }
  async secureDesktop() { return this.secure; }
  async dispose() { this.calls.push("dispose"); }
}

const win = (id: string, app: string, title: string, bounds: ComputerRect, extra: Partial<ComputerWindowInfo> = {}): ComputerWindowInfo =>
  ({ id, pid: Number(id.replace(/\D/g, "")) || 1, app, title, bounds, focused: false, minimized: false, ...extra });

function makeDisplay(over: Partial<ScreenDisplay> = {}): ScreenDisplay {
  return { id: "1", primary: true, name: "Display 1", input: { x: 0, y: 0, width: 1920, height: 1080 }, dip: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, capture: { width: 1920, height: 1080 }, ...over };
}

function setup(over: { displays?: ScreenDisplay[]; settings?: Partial<ComputerUseConfig>; frame?: (d: ScreenDisplay) => FakeFrame; idleMs?: number; uac?: HostEnv["uac"]; taken?: Set<string> } = {}) {
  const driver = new FakeDriver();
  let registrations = 0;
  const displays = over.displays ?? [makeDisplay()];
  const frames: FakeFrame[] = [];
  const composed: Array<{ parts: ComposePart[]; size: ComputerSize }> = [];
  const changeListeners = new Set<() => void>();
  const shortcuts = new Map<string, () => void>();
  const indicator = { show: vi.fn(), update: vi.fn(), flash: vi.fn(), hide: vi.fn(), dispose: vi.fn() };
  const audit = { append: vi.fn(), list: vi.fn(async () => []), clear: vi.fn(async () => undefined) };
  const states: unknown[] = [];
  let clip = "orig";
  const env: HostEnv = {
    platform: "win32", driver,
    screen: {
      displays: () => displays,
      onChange: l => { changeListeners.add(l); return { dispose: () => { changeListeners.delete(l); } }; },
      grab: async (d, hint) => { const f = over.frame?.(d) ?? new FakeFrame(hint?.size.width ?? d.capture.width, hint?.size.height ?? d.capture.height); frames.push(f); return f; },
      compose: (parts, size) => { composed.push({ parts, size }); const f = new FakeFrame(size.width, size.height); frames.push(f); return f; },
    },
    clipboard: { read: () => clip, write: t => { clip = t; } },
    audit, indicator,
    killSwitch: new KillSwitch({ register: (a, cb) => { registrations++; if (over.taken?.has(a)) return false; shortcuts.set(a, cb); return true; }, unregister: a => { shortcuts.delete(a); } }),
    selfPids: () => [9999],
    permissions: () => ({ screen: "n/a", accessibility: "n/a" }),
    pickFolder: async () => undefined,
    onState: s => { states.push(s); },
    idleMs: "idleMs" in over ? over.idleMs : 60_000,
    uac: over.uac,
  };
  const host = createComputerHost(env);
  host.applySettings({ ...DEFAULT_COMPUTER_USE, ...over.settings });
  return { host, driver, frames, indicator, audit, shortcuts, states, changeListeners, displays, composed, registrations: () => registrations };
}

const viewReq = (extra: object = {}) => ({ maxEdge: 1280, quality: 70, purpose: "view" as const, mask: [] as string[], thumbnail: true, ...extra });

describe("capture and view mapping", () => {
  it("returns a view whose physical size is the display and whose image respects maxEdge", async () => {
    const { host, frames } = setup();
    const shot = await host.capture(viewReq());
    expect(shot.view).toMatchObject({ displayId: "1", origin: { x: 0, y: 0 }, physical: { width: 1920, height: 1080 }, image: { width: 1280, height: 720 } });
    expect(shot.image).toMatchObject({ mime: "image/jpeg", width: 1280, height: 720 });
    expect(shot.thumb?.width).toBe(800);
    expect(frames[0].encodes[0]).toEqual({ size: { width: 1280, height: 720 }, quality: 70 });
  });

  it("maps clicks through the latest view with a 150% scaled display", async () => {
    const d = makeDisplay({ input: { x: 0, y: 0, width: 2880, height: 1620 }, dip: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1.5, capture: { width: 2880, height: 1620 } });
    const { host, driver } = setup({ displays: [d], settings: { pointerMotion: "smooth" } });
    const { view } = await host.capture(viewReq());
    expect(view!.image).toEqual({ width: 1280, height: 720 });
    await host.input({ kind: "click", at: { x: 640, y: 360 }, viewId: view!.viewId, button: "left", count: 1, modifiers: [] });
    expect(driver.calls).toContain("glide 1440,810 110");
    expect(driver.calls).toContain("button left click 1");
  });

  it("builds a new view for a region (origin offset included) and keeps zoom transient", async () => {
    const { host, driver } = setup({ settings: { pointerMotion: "smooth" } });
    const base = await host.capture(viewReq());
    const zoom = await host.capture(viewReq({ purpose: "zoom", viewId: base.view!.viewId, region: [640, 360, 960, 540], quality: 70 }));
    expect(zoom.view).toBeUndefined();
    expect(zoom.image.width).toBeGreaterThanOrEqual(480);
    const region = await host.capture(viewReq({ viewId: base.view!.viewId, region: [640, 360, 1280, 720] }));
    expect(region.view).toMatchObject({ origin: { x: 960, y: 540 }, physical: { width: 960, height: 540 } });
    await host.input({ kind: "move", to: { x: 0, y: 0 }, viewId: region.view!.viewId });
    expect(driver.calls.find(c => c.startsWith("glide"))).toBe("glide 960,540 110");
    // the base view is still valid after a zoom
    await expect(host.targetAt(base.view!.viewId, { x: 1, y: 1 })).resolves.toBeUndefined();
  });

  it("boosts zoom quality and caps it", async () => {
    const { host, frames } = setup();
    await host.capture(viewReq({ purpose: "zoom", quality: 90 }));
    expect(frames[0].encodes[0].quality).toBe(95);
    // The second zoom reuses the cached full-resolution grab (no input in between), so it is encoded on the same frame.
    await host.capture(viewReq({ purpose: "zoom", quality: 60 }));
    expect(frames).toHaveLength(1);
    expect(frames[0].encodes[2].quality).toBe(75);
  });

  it("rejects unknown and stale views with BAD_VIEW, including after a display change", async () => {
    const { host, changeListeners } = setup();
    await expect(host.input({ kind: "move", to: { x: 1, y: 1 }, viewId: "nope" })).rejects.toMatchObject({ code: "BAD_VIEW" });
    const { view } = await host.capture(viewReq());
    for (const l of changeListeners) l();
    await expect(host.input({ kind: "move", to: { x: 1, y: 1 }, viewId: view!.viewId })).rejects.toMatchObject({ code: "BAD_VIEW" });
    await expect(host.capture(viewReq({ viewId: view!.viewId, region: [0, 0, 10, 10] }))).rejects.toMatchObject({ code: "BAD_VIEW" });
  });

  it("rejects out-of-range coordinates instead of clamping", async () => {
    const { host } = setup();
    const { view } = await host.capture(viewReq());
    await expect(host.input({ kind: "click", at: { x: 1280, y: 0 }, viewId: view!.viewId, button: "left", count: 1, modifiers: [] })).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
  });

  it("crops to a window and reports NOT_FOUND for unknown windows", async () => {
    const { host, driver, frames } = setup();
    driver.list = [win("0x10", "notepad.exe", "Untitled", { x: 100, y: 200, width: 640, height: 480 })];
    const shot = await host.capture(viewReq({ window: "0x10" }));
    expect(shot.view).toMatchObject({ origin: { x: 100, y: 200 }, physical: { width: 640, height: 480 } });
    expect(frames[0].crops[0]).toEqual({ x: 100, y: 200, width: 640, height: 480 });
    await expect(host.capture(viewReq({ window: "0x99" }))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(host.capture(viewReq({ window: "0x10", region: [0, 0, 1, 1], viewId: shot.view!.viewId }))).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
  });

  it("paints blocked windows black and leaves them out of the window list", async () => {
    const { host, driver, frames } = setup();
    driver.list = [
      win("0x1", "notepad.exe", "Untitled", { x: 0, y: 0, width: 500, height: 400 }, { focused: true }),
      win("0x2", "1password.exe", "1Password", { x: 960, y: 540, width: 480, height: 270 }),
      win("0x3", "calc.exe", "Calculator", { x: 10, y: 10, width: 10, height: 10 }, { minimized: true }),
    ];
    const shot = await host.capture(viewReq({ mask: [...DEFAULT_BLOCKED_APPS] }));
    expect(shot.masked).toBe(1);
    // the screen is grabbed at the size the model gets (1280 of 1920), so the mask rectangle is in that frame's pixels
    expect(frames[0].width).toBe(1280);
    expect(frames[0].fills.map(r => [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)])).toEqual([[640, 360, 320, 180]]);
    expect(shot.windows.map(w => w.app)).toEqual(["notepad.exe"]);
  });

  it("fails closed when windows cannot be listed but masks were requested", async () => {
    const { host, driver } = setup();
    driver.windows = async () => { throw new ComputerError("TIMEOUT", "slow"); };
    await expect(host.capture(viewReq({ mask: ["1password"] }))).rejects.toMatchObject({ code: "TIMEOUT" });
    await expect(host.capture(viewReq())).resolves.toMatchObject({ windows: [] });
  });

  it("reports the cursor in image pixels when it is inside the capture", async () => {
    const { host, driver } = setup();
    driver.position = { x: 960, y: 540 };
    expect((await host.capture(viewReq())).cursor).toEqual({ x: 640, y: 360 });
  });

  it("picks displays by id, 1-based index or default, and lists them", async () => {
    const a = makeDisplay();
    const b = makeDisplay({ id: "77", primary: false, name: "Side", input: { x: -1920, y: 0, width: 1920, height: 1080 } });
    expect(selectDisplay([a, b], "").id).toBe("1");
    expect(selectDisplay([a, b], "2").id).toBe("77");
    expect(selectDisplay([a, b], "77").id).toBe("77");
    expect(() => selectDisplay([a, b], "9")).toThrowError(/Unknown display/);
    const { host } = setup({ displays: [a, b], settings: { displayScope: "all" } });
    expect((await host.displays()).map(d => [d.index, d.id, d.primary])).toEqual([[1, "1", true], [2, "77", false]]);
    const shot = await host.capture(viewReq({ display: "2" }));
    expect(shot.view!.origin).toEqual({ x: -1920, y: 0 });
  });

  it("re-encodes smaller when the image exceeds the size ceiling", async () => {
    const big = "A".repeat(7 * 1024 * 1024);
    const { host, frames } = setup({ frame: d => { const f = new FakeFrame(d.capture.width, d.capture.height); let n = 0; f.encode = (size, quality) => { f.encodes.push({ size, quality }); return { mime: "image/jpeg", base64: ++n < 3 ? big : "QUJD", width: size.width, height: size.height }; }; return f; } });
    const shot = await host.capture(viewReq());
    expect(frames[0].encodes.length).toBeGreaterThanOrEqual(3);
    expect(shot.image.base64).toBe("QUJD");
    expect(shot.view!.image.width).toBe(shot.image.width);
  });

  it("blank captures on macOS become a PERMISSION error", async () => {
    const d = makeDisplay();
    const { host } = setup({ frame: disp => new FakeFrame(disp.capture.width, disp.capture.height, undefined, true) });
    (host as unknown as { platform: string }).platform = "darwin";
    await expect(host.capture(viewReq())).rejects.toMatchObject({ code: "PERMISSION" });
    void d;
  });
});

describe("input", () => {
  const view = async (h: ReturnType<typeof setup>["host"]) => (await h.capture(viewReq())).view!.viewId;

  it("click holds modifiers around the click and always releases them", async () => {
    const { host, driver } = setup();
    const viewId = await view(host);
    await host.input({ kind: "click", at: { x: 100, y: 100 }, viewId, button: "right", count: 2, modifiers: ["Shift", "ctrl"] });
    expect(driver.calls.filter(c => c.startsWith("keys") || c.startsWith("button"))).toEqual(["keys down shift+ctrl", "button right click 2", "keys up shift+ctrl"]);
    driver.calls.length = 0;
    driver.button = async () => { throw new ComputerError("DRIVER", "boom"); };
    await expect(host.input({ kind: "click", viewId, button: "left", count: 1, modifiers: ["alt"] })).rejects.toThrow("boom");
    expect(driver.calls).toContain("keys up alt");
  });

  it("rejects non-modifier keys as click modifiers", async () => {
    const { host } = setup();
    const viewId = await view(host);
    await expect(host.input({ kind: "click", viewId, button: "left", count: 1, modifiers: ["a"] })).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
  });

  it("drag, scroll, type and key reach the driver with validated values", async () => {
    const { host, driver } = setup();
    const viewId = await view(host);
    await host.input({ kind: "drag", from: { x: 10, y: 10 }, to: { x: 110, y: 60 }, viewId, button: "left", durationMs: 300 });
    await host.input({ kind: "scroll", at: { x: 500, y: 300 }, viewId, dx: 0, dy: 3 });
    await host.input({ kind: "type", text: "héllo 世界 😀", delayMs: 0 });
    await host.input({ kind: "key", keys: ["Control", "a"] });
    expect(driver.calls).toContain("drag 15,15->165,90 left 300");
    expect(driver.calls).toContain("wheel 0,3");
    expect(driver.calls).toContain("type héllo 世界 😀 0");
    expect(driver.calls).toContain("keys press ctrl+a");
  });

  it("validates sizes in the host too", async () => {
    const { host } = setup();
    const viewId = await view(host);
    await expect(host.input({ kind: "scroll", viewId, dx: 0, dy: 51 })).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
    await expect(host.input({ kind: "type", text: "x".repeat(4001), delayMs: 0 })).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
    await expect(host.input({ kind: "type", text: "", delayMs: 0 })).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
    await expect(host.input({ kind: "type", text: "a", delayMs: 500 })).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
    await expect(host.input({ kind: "drag", from: { x: 1, y: 1 }, to: { x: 2, y: 2 }, viewId, button: "left", durationMs: 99999 })).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
    await expect(host.input({ kind: "hold", keys: ["a"], durationMs: 60_000 })).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
  });

  it("refuses Windows keys, the emergency chord and Ctrl+Alt+Delete", async () => {
    const { host, driver } = setup();
    await expect(host.input({ kind: "key", keys: ["win", "r"] })).rejects.toMatchObject({ code: "BLOCKED" });
    await expect(host.input({ kind: "key", keys: ["ctrl", "alt", "shift", "backspace"] })).rejects.toMatchObject({ code: "BLOCKED" });
    await expect(host.input({ kind: "key", keys: ["ctrl", "alt", "delete"] })).rejects.toMatchObject({ code: "BLOCKED" });
    // launcher chords: Start menu, Linux run dialog, window menu, terminal launcher, Task Manager
    for (const keys of [["ctrl", "escape"], ["alt", "f2"], ["alt", "space"], ["ctrl", "alt", "t"], ["ctrl", "shift", "escape"]]) {
      await expect(host.input({ kind: "key", keys }), keys.join("+")).rejects.toMatchObject({ code: "BLOCKED" });
      await expect(host.input({ kind: "hold", keys, durationMs: 100 }), keys.join("+")).rejects.toMatchObject({ code: "BLOCKED" });
    }
    expect(driver.calls.some(c => c.startsWith("keys"))).toBe(false);
  });

  it("refuses typing into a password-like field and acting on elevated windows or the secure desktop", async () => {
    const { host, driver } = setup();
    driver.password = true;
    await expect(host.input({ kind: "type", text: "hunter2", delayMs: 0 })).rejects.toMatchObject({ code: "BLOCKED" });
    driver.password = false;
    driver.under = win("0x5", "regedit.exe", "Registry Editor", { x: 0, y: 0, width: 10, height: 10 }, { elevated: true });
    const viewId = await view(host);
    await expect(host.input({ kind: "click", at: { x: 5, y: 5 }, viewId, button: "left", count: 1, modifiers: [] })).rejects.toMatchObject({ code: "ELEVATED" });
    driver.under = undefined;
    driver.secure = true;
    await expect(host.input({ kind: "key", keys: ["a"] })).rejects.toMatchObject({ code: "SECURE_DESKTOP" });
  });

  it("no longer refuses normal capture or input just for being elevated (SPEC8b): only elevated target windows are blocked", async () => {
    const { host, driver } = setup();
    driver.state = { ready: true, elevated: true, sessionType: "win32" };
    // The host no longer throws ELEVATED merely because OpenCursor is elevated; capture and input to a normal window work (the per-action
    // elevated-off refusal now lives in the pure policy, and driving an actual elevated target window is still blocked by refuseElevated).
    await expect(host.capture(viewReq())).resolves.toBeTruthy();
    await expect(host.input({ kind: "key", keys: ["a"] })).resolves.toBeTruthy();
  });

  it("reports the window that received the input", async () => {
    const { host, driver } = setup();
    driver.under = win("0x7", "notepad.exe", "Untitled", { x: 0, y: 0, width: 100, height: 100 });
    const viewId = await view(host);
    const result = await host.input({ kind: "click", at: { x: 10, y: 10 }, viewId, button: "left", count: 1, modifiers: [] });
    expect(result.target).toMatchObject({ app: "notepad.exe", title: "Untitled", windowId: "0x7", isSelf: false });
    expect(result.physical).toEqual({ x: 15, y: 15 });
  });

  it("times out a hung driver call and interrupts it", async () => {
    const { host, driver } = setup();
    driver.cursor = () => new Promise(() => undefined);
    vi.useFakeTimers();
    try {
      const p = host.input({ kind: "key", keys: ["a"] });
      const assertion = expect(p).rejects.toMatchObject({ code: "TIMEOUT" });
      await vi.advanceTimersByTimeAsync(6000);
      await assertion;
      expect(driver.aborted).toBeGreaterThan(0);
    } finally { vi.useRealTimers(); }
  });

  it("aborting the signal rejects with STOPPED, interrupts the driver and releases input", async () => {
    const { host, driver } = setup();
    let release!: () => void;
    driver.holdOpen = new Promise(r => { release = r; });
    const ctl = new AbortController();
    const p = host.input({ kind: "hold", keys: ["w"], durationMs: 5000 }, ctl.signal);
    await new Promise(r => setTimeout(r, 30));
    ctl.abort();
    await expect(p).rejects.toMatchObject({ code: "STOPPED" });
    expect(driver.aborted).toBe(1);
    expect(driver.calls).toContain("releaseAll");
    release();
  });

  it("an already aborted signal never reaches the driver", async () => {
    const { host, driver } = setup();
    const ctl = new AbortController();
    ctl.abort();
    await expect(host.input({ kind: "key", keys: ["a"] }, ctl.signal)).rejects.toMatchObject({ code: "STOPPED" });
    expect(driver.calls).toEqual([]);
  });

  it("hold presses, waits and releases in reverse order", async () => {
    const { host, driver } = setup();
    await host.input({ kind: "hold", keys: ["shift", "w"], durationMs: 80 });
    expect(driver.calls.filter(c => c.startsWith("keys"))).toEqual(["keys down shift+w", "keys up w+shift"]);
  });
});

describe("run control and emergency stop", () => {
  it("shows the indicator and arms the shortcut only while a run is active", () => {
    const { host, indicator, shortcuts, states } = setup();
    expect(shortcuts.size).toBe(0);
    const run = host.begin("chat-1", "Working");
    expect(indicator.show).toHaveBeenCalledWith("Working", expect.anything(), false);
    expect([...shortcuts.keys()]).toEqual(["Ctrl+Alt+Shift+Backspace"]);
    run.activity("Clicked (1, 2)");
    expect(indicator.update).toHaveBeenCalledWith("Clicked (1, 2)", false);
    expect(states.at(-1)).toMatchObject({ controlling: true, label: "Clicked (1, 2)", stopped: false, shortcut: "Ctrl+Alt+Shift+Backspace" });
    run.dispose();
    expect(indicator.hide).toHaveBeenCalled();
    expect(shortcuts.size).toBe(0);
    expect(states.at(-1)).toMatchObject({ controlling: false });
  });

  it("respects showIndicator=false and applies setting changes live", () => {
    const { host, indicator } = setup({ settings: { showIndicator: false } });
    host.begin("c", "x");
    expect(indicator.show).not.toHaveBeenCalled();
    host.applySettings({ ...DEFAULT_COMPUTER_USE, showIndicator: true });
    expect(indicator.show).toHaveBeenCalledTimes(1);
    host.applySettings({ ...DEFAULT_COMPUTER_USE, showIndicator: false });
    expect(indicator.hide).toHaveBeenCalled();
  });

  it("refuses a second concurrent controller with BUSY and lets the same chat continue", () => {
    const { host } = setup();
    host.begin("chat-1", "a");
    expect(() => host.begin("chat-2", "b")).toThrowError(/Another chat/);
    expect(() => host.begin("chat-1", "again")).not.toThrow();
  });

  it("a refused second run does not replace the owner's settings", () => {
    const { host } = setup();
    const settingsOf = () => (host as unknown as { settings: ComputerUseConfig }).settings;
    host.begin("chat-1", "a");
    host.applySettings({ ...DEFAULT_COMPUTER_USE, blockPasswordFields: false }, "chat-1");
    host.applySettings({ ...DEFAULT_COMPUTER_USE, blockPasswordFields: true }, "chat-2");
    expect(settingsOf().blockPasswordFields).toBe(false);
    host.applySettings({ ...DEFAULT_COMPUTER_USE, blockPasswordFields: true }, "chat-1");
    expect(settingsOf().blockPasswordFields).toBe(true);
  });

  it("the idle watchdog ends a run that never disposes", async () => {
    vi.useFakeTimers();
    try {
      const driver = new FakeDriver();
      const base = setup();
      void driver;
      // a fresh host with a short idle time
      const env = { ...(base.host as unknown as { env: HostEnv }).env };
      void env;
      base.host.begin("chat-1", "idle");
      expect(base.shortcuts.size).toBe(1);
      await vi.advanceTimersByTimeAsync(61_000);
      expect(base.shortcuts.size).toBe(0);
      expect(base.indicator.hide).toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("an emergency stop with nothing running does not fail the next run", async () => {
    const { host } = setup();
    await host.emergencyStop("window");
    expect(host.stopped).toBe(false);
    await expect(host.capture(viewReq())).resolves.toBeDefined();
  });

  it("tells state listeners when a run starts and ends", () => {
    const { host } = setup();
    let changes = 0;
    const sub = host.onStateChanged!(() => { changes++; });
    const handle = host.begin("chat-1", "running");
    expect(changes).toBeGreaterThan(0);
    const afterBegin = changes;
    handle.dispose();
    expect(changes).toBeGreaterThan(afterBegin);
    sub.dispose();
    const quiet = changes;
    host.begin("chat-1", "again").dispose();
    expect(changes).toBe(quiet);
  });

  it("emergency stop aborts, releases input, flashes the indicator, audits once and notifies listeners once", async () => {
    const { host, driver, indicator, audit, shortcuts } = setup();
    const heard: string[] = [];
    host.onEmergencyStop(r => heard.push(r));
    host.begin("chat-1", "running");
    const shortcut = shortcuts.get("Ctrl+Alt+Shift+Backspace")!;
    shortcut();
    await new Promise(r => setTimeout(r, 10));
    expect(host.stopped).toBe(true);
    expect(driver.aborted).toBe(1);
    expect(driver.calls).toContain("releaseAll");
    expect(indicator.flash).toHaveBeenCalledWith("Stopped", 2000);
    expect(audit.append).toHaveBeenCalledTimes(1);
    expect(audit.append.mock.calls[0][0]).toMatchObject({ result: "stopped", convId: "chat-1", summary: "emergency stop (shortcut)" });
    expect(heard).toEqual(["shortcut"]);
    await host.emergencyStop("again");
    expect(heard).toEqual(["shortcut"]);
    expect(shortcuts.size).toBe(0);
    await expect(host.input({ kind: "key", keys: ["a"] })).rejects.toMatchObject({ code: "STOPPED" });
    await expect(host.capture(viewReq())).rejects.toMatchObject({ code: "STOPPED" });
    host.begin("chat-1", "next run");
    expect(host.stopped).toBe(false);
    await expect(host.input({ kind: "key", keys: ["a"] })).resolves.toBeDefined();
  });

  it("emergency stop cancels an input call that is in flight", async () => {
    const { host, driver } = setup();
    host.begin("c", "x");
    driver.holdOpen = new Promise(() => undefined);
    const p = host.input({ kind: "hold", keys: ["w"], durationMs: 5000 });
    await new Promise(r => setTimeout(r, 20));
    await host.emergencyStop("ui");
    await expect(p).rejects.toMatchObject({ code: "STOPPED" });
  });
});

describe("dead-run guard (watchdog)", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("a later action revives a session the guard ended, with the indicator and the kill switch", async () => {
    vi.useFakeTimers();
    const { host, indicator, shortcuts } = setup({ idleMs: 1000 });
    const run = host.begin("chat-1", "first");
    expect(shortcuts.size).toBe(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(shortcuts.size).toBe(0);
    expect(indicator.hide).toHaveBeenCalledTimes(1);
    // the run is still alive (long model pause): its next action must not run without the safety UI
    run.activity("Clicked (1, 1)");
    expect(shortcuts.size).toBe(1);
    expect(indicator.show).toHaveBeenCalledTimes(2);
    expect(host.runtimeState()).toMatchObject({ controlling: true });
    // begin() for the same run is idempotent and also brings everything back
    await vi.advanceTimersByTimeAsync(1500);
    expect(shortcuts.size).toBe(0);
    host.begin("chat-1", "again");
    expect(shortcuts.size).toBe(1);
    expect(indicator.show).toHaveBeenCalledTimes(3);
  });

  it("does not revive a stopped or disposed session", async () => {
    vi.useFakeTimers();
    const { host, shortcuts } = setup({ idleMs: 1000 });
    const run = host.begin("chat-1", "x");
    await host.emergencyStop("ui");
    run.activity("later");
    expect(shortcuts.size).toBe(0);
    expect(host.runtimeState()).toMatchObject({ controlling: true, stopped: true });
  });

  it("never ends the session while an operation is in flight, however long it takes", async () => {
    vi.useFakeTimers();
    const { host, driver, shortcuts, indicator } = setup({ idleMs: 1000 });
    host.begin("chat-1", "typing");
    let release!: () => void;
    driver.holdOpen = new Promise(r => { release = r; });
    const held = host.input({ kind: "hold", keys: ["w"], durationMs: 3000 });
    await vi.advanceTimersByTimeAsync(2500);
    expect(shortcuts.size).toBe(1);
    expect(indicator.hide).not.toHaveBeenCalled();
    release();
    await vi.advanceTimersByTimeAsync(3500);
    await held;
    // once nothing is running any more, the guard applies again
    await vi.advanceTimersByTimeAsync(1500);
    expect(shortcuts.size).toBe(0);
  });

  it("lifts the input helper's abort latch when a session starts", () => {
    const { host, driver } = setup();
    host.begin("chat-1", "x");
    expect(driver.resets).toBe(1);
  });

  it("an unrelated settings change after an emergency stop neither re-shows the indicator nor re-arms the shortcut", async () => {
    const { host, indicator, shortcuts } = setup();
    host.begin("chat-1", "x");
    await host.emergencyStop("ui");
    indicator.show.mockClear();
    host.applySettings({ ...DEFAULT_COMPUTER_USE, clipboardAccess: true });
    expect(indicator.show).not.toHaveBeenCalled();
    expect(shortcuts.size).toBe(0);
  });
});

describe("emergency stop between driver calls", () => {
  it("a stop that lands while the pre-click window lookup is pending prevents the click", async () => {
    const { host, driver } = setup();
    host.begin("chat-1", "x");
    const viewId = (await host.capture(viewReq())).view!.viewId;
    let answer!: () => void;
    driver.windowAt = () => new Promise(resolve => { answer = () => resolve(undefined); });
    const click = host.input({ kind: "click", at: { x: 10, y: 10 }, viewId, button: "left", count: 1, modifiers: [] });
    const settled = expect(click).rejects.toMatchObject({ code: "STOPPED" });
    await new Promise(r => setTimeout(r, 20));
    await host.emergencyStop("shortcut");
    answer();
    await settled;
    await new Promise(r => setTimeout(r, 200));
    expect(driver.calls.filter(c => c.startsWith("glide") || c.startsWith("button"))).toEqual([]);
  });

  it("a stop between the glide and the button press prevents the button press", async () => {
    const { host, driver } = setup();
    host.begin("chat-1", "x");
    const viewId = (await host.capture(viewReq())).view!.viewId;
    driver.glide = async function (to: ComputerPoint) { this.calls.push(`glide ${to.x},${to.y}`); await host.emergencyStop("shortcut"); };
    await expect(host.input({ kind: "click", at: { x: 10, y: 10 }, viewId, button: "left", count: 1, modifiers: [] })).rejects.toMatchObject({ code: "STOPPED" });
    await new Promise(r => setTimeout(r, 100));
    expect(driver.calls.some(c => c.startsWith("button"))).toBe(false);
  });
});

describe("typing", () => {
  it("types long text in chunks and stops when another window takes the focus", async () => {
    const { host, driver } = setup();
    const a = win("0x1", "notepad.exe", "A", { x: 0, y: 0, width: 5, height: 5 }, { focused: true });
    const b = win("0x2", "mail.exe", "B", { x: 0, y: 0, width: 5, height: 5 }, { focused: true });
    let lookups = 0;
    driver.foreground = async () => (++lookups <= 2 ? a : b);
    await expect(host.input({ kind: "type", text: "x".repeat(400), delayMs: 0 })).rejects.toMatchObject({ code: "BLOCKED", message: expect.stringMatching(/focused window changed/) });
    expect(driver.calls.filter(c => c.startsWith("type"))).toHaveLength(2);
  });

  it("types the whole text when the window stays focused, one chunk for short text", async () => {
    const { host, driver } = setup();
    driver.list = [win("0x1", "notepad.exe", "A", { x: 0, y: 0, width: 5, height: 5 }, { focused: true })];
    await host.input({ kind: "type", text: "short", delayMs: 0 });
    expect(driver.calls.filter(c => c.startsWith("type"))).toEqual(["type short 0"]);
    driver.calls.length = 0;
    await host.input({ kind: "type", text: "y".repeat(500), delayMs: 0 });
    expect(driver.calls.filter(c => c.startsWith("type")).map(c => c.length)).toEqual([`type ${"y".repeat(160)} 0`.length, `type ${"y".repeat(160)} 0`.length, `type ${"y".repeat(160)} 0`.length, `type ${"y".repeat(20)} 0`.length]);
  });

  it("stops when the focused field turns into a password field mid-text", async () => {
    const { host, driver } = setup();
    driver.list = [win("0x1", "notepad.exe", "A", { x: 0, y: 0, width: 5, height: 5 }, { focused: true })];
    let checks = 0;
    driver.focusedPassword = async () => ++checks > 1;
    await expect(host.input({ kind: "type", text: "z".repeat(400), delayMs: 0 })).rejects.toMatchObject({ code: "BLOCKED", message: expect.stringMatching(/password/) });
    expect(driver.calls.filter(c => c.startsWith("type"))).toHaveLength(1);
  });

  it("foreground() reports a password-like focused field so policy and audit can use it", async () => {
    const { host, driver } = setup();
    driver.list = [win("0x1", "chrome.exe", "Sign in", { x: 0, y: 0, width: 5, height: 5 }, { focused: true })];
    expect(await host.foreground()).toMatchObject({ app: "chrome.exe" });
    expect((await host.foreground())?.passwordField).toBeUndefined();
    driver.password = true;
    expect(await host.foreground()).toMatchObject({ app: "chrome.exe", passwordField: true });
  });
});

describe("window lists and application launching", () => {
  it("never offers the on-screen indicator to the model", async () => {
    const { host, driver } = setup();
    driver.list = [
      win("0x1", "notepad.exe", "Doc", { x: 0, y: 0, width: 50, height: 50 }, { focused: true }),
      win("0x9", "electron.exe", INDICATOR_TITLE, { x: 600, y: 8, width: 460, height: 46 }, { pid: 9999 }),
      win("0x8", "other.exe", INDICATOR_TITLE, { x: 0, y: 0, width: 5, height: 5 }),
    ];
    expect((await host.windows()).map(w => w.id)).toEqual(["0x1", "0x8"]);
    expect((await host.capture(viewReq())).windows.map(w => w.id)).toEqual(["0x1", "0x8"]);
  });

  it("judges the resolved application before launching it", async () => {
    const opens = (d: FakeDriver) => { const launch = d.launch.bind(d); d.launch = async name => { const r = await launch(name); d.list = [...d.list, win("0x77", "app.exe", "New", { x: 0, y: 0, width: 5, height: 5 })]; return r; }; };
    const { host, driver } = setup();
    opens(driver);
    driver.resolveApp = async name => (name === "pass" ? "1Password" : name === "term" ? "Windows Terminal" : name === "dsk" ? "Notepad" : name);
    await expect(host.openApplication("pass")).rejects.toMatchObject({ code: "BLOCKED" });
    await expect(host.openApplication("term")).rejects.toMatchObject({ code: "BLOCKED", message: expect.stringMatching(/Shell tool/) });
    expect(driver.calls.some(c => c.startsWith("launch"))).toBe(false);
    await host.openApplication("dsk");
    expect(driver.calls).toContain("launch Notepad");
    const terminals = setup({ settings: { allowTerminals: true } });
    opens(terminals.driver);
    terminals.driver.resolveApp = async () => "Windows Terminal";
    await terminals.host.openApplication("term");
    expect(terminals.driver.calls).toContain("launch Windows Terminal");
    const denied = setup({ settings: { deniedApps: ["notepad"] } });
    await expect(denied.host.openApplication("Notepad")).rejects.toMatchObject({ code: "BLOCKED" });
  });
});

describe("passive status", () => {
  it("polling the settings page neither starts the input helper nor grabs the emergency shortcut", async () => {
    const { host, driver, registrations } = setup();
    for (let i = 0; i < 3; i++) expect(await host.status({ passive: true })).toMatchObject({ available: true, running: false, shortcutRegistered: true });
    expect(driver.starts).toBe(0);
    expect(registrations()).toBe(0);
  });

  it("a real status (Test, or the first action) starts the driver and probes the shortcut once per minute", async () => {
    const { host, driver, registrations } = setup();
    expect(await host.status()).toMatchObject({ available: true });
    expect(driver.starts).toBe(1);
    expect(registrations()).toBe(1);
    await host.status();
    expect(registrations()).toBe(1);
    // once started, passive reads reuse the known state instead of asking the driver again
    const starts = driver.starts;
    driver.state = { ready: true, elevated: true, sessionType: "win32" };
    expect(await host.status({ passive: true })).toMatchObject({ available: true });
    expect(driver.starts).toBe(starts);
  });
});


describe("windows, apps, clipboard, files", () => {
  it("lists windows with isSelf and focuses by id with verification", async () => {
    const { host, driver } = setup();
    driver.list = [win("0x1", "notepad.exe", "Doc", { x: 0, y: 0, width: 5, height: 5 }), win("0x9", "electron.exe", "OpenCursor", { x: 0, y: 0, width: 5, height: 5 }, { pid: 9999 })];
    expect((await host.windows()).map(w => [w.id, w.isSelf])).toEqual([["0x1", false], ["0x9", true]]);
    expect(await host.focusWindow("0x1")).toMatchObject({ app: "notepad.exe", windowId: "0x1" });
    await expect(host.focusWindow("0x404")).rejects.toMatchObject({ code: "NOT_FOUND" });
    driver.focus = async () => false;
    await expect(host.focusWindow("0x1")).rejects.toMatchObject({ code: "DRIVER", message: expect.stringMatching(/refused/) });
  });

  it("refuses to focus an elevated window", async () => {
    const { host, driver } = setup();
    driver.list = [win("0x1", "x.exe", "Admin", { x: 0, y: 0, width: 5, height: 5 }, { elevated: true })];
    await expect(host.focusWindow("0x1")).rejects.toMatchObject({ code: "ELEVATED" });
  });

  it("opens an application by name only and returns the new window", async () => {
    const { host, driver } = setup();
    driver.list = [win("0x1", "old.exe", "Old", { x: 0, y: 0, width: 5, height: 5 })];
    const launch = driver.launch.bind(driver);
    driver.launch = async name => { const r = await launch(name); driver.list = [...driver.list, win("0x2", "notepad.exe", "Untitled", { x: 0, y: 0, width: 5, height: 5 })]; return r; };
    expect(await host.openApplication("Notepad")).toMatchObject({ app: "notepad.exe", windowId: "0x2" });
    for (const bad of ["C:\\Windows\\notepad.exe", "../x", "a/b", "x\u0000y", "", "a".repeat(201)]) {
      await expect(host.openApplication(bad)).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
    }
  });

  it("clipboard honours the setting and the size limit and round-trips text", async () => {
    const off = setup();
    await expect(off.host.clipboard.read()).rejects.toMatchObject({ code: "BLOCKED" });
    await expect(off.host.clipboard.write("x")).rejects.toMatchObject({ code: "BLOCKED" });
    const on = setup({ settings: { permissions: { ...DEFAULT_COMPUTER_USE.permissions, read_clipboard: "allow", write_clipboard: "allow" } } });
    await on.host.clipboard.write("round trip \u4e2d");
    expect(await on.host.clipboard.read()).toBe("round trip \u4e2d");
    await expect(on.host.clipboard.write("x".repeat(20_001))).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
  });

  describe("saveScreenshot", () => {
    let dir: string;
    beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-shot-")); });
    afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });
    it("writes nothing unless enabled with a folder, then writes a generated file name", async () => {
      const image = { mime: "image/jpeg" as const, base64: Buffer.from("jpegdata").toString("base64"), width: 1, height: 1 };
      expect(await setup().host.saveScreenshot(image, "x")).toBeUndefined();
      expect(await setup({ settings: { saveScreenshots: true, screenshotFolder: "" } }).host.saveScreenshot(image, "x")).toBeUndefined();
      const { host } = setup({ settings: { saveScreenshots: true, screenshotFolder: dir } });
      const file = await host.saveScreenshot(image, "../../evil")!;
      expect(path.dirname(file!)).toBe(dir);
      expect(path.basename(file!)).toMatch(/^opencursor-\d{8}-\d{6}-\d+\.jpg$/);
      expect(await fs.readFile(file!, "utf8")).toBe("jpegdata");
    });
    it("reports a missing folder", async () => {
      const { host } = setup({ settings: { saveScreenshots: true, screenshotFolder: path.join(dir, "nope") } });
      await expect(host.saveScreenshot({ mime: "image/jpeg", base64: "QUJD", width: 1, height: 1 }, "x")).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });
});

describe("status, test and dispose", () => {
  it("test() returns a preview, capture and input results without sending any input", async () => {
    const { host, driver } = setup();
    const result = await host.test();
    expect(result.ok).toBe(true);
    expect(result.preview).toMatch(/^data:image\/jpeg;base64,/);
    expect(result.capture).toMatchObject({ ok: true, width: 960, height: 540 });
    expect(result.input.ok).toBe(true);
    expect(driver.calls.filter(c => c.startsWith("button") || c.startsWith("type") || c.startsWith("keys") || c.startsWith("glide") || c.startsWith("wheel"))).toEqual([]);
  });

  it("test() still works after an emergency stop and reports a failing capture", async () => {
    const { host } = setup();
    await host.emergencyStop("ui");
    expect((await host.test()).ok).toBe(true);
    const failing = setup({ frame: () => { throw new ComputerError("DRIVER", "no screen"); } });
    const r = await failing.host.test();
    expect(r.ok).toBe(false);
    expect(r.capture).toMatchObject({ ok: false, error: "no screen" });
  });

  it("status reflects readiness and whether the shortcut can be registered", async () => {
    const { host, driver } = setup();
    expect(await host.status()).toMatchObject({ available: true, platform: "win32", displays: 1, shortcutRegistered: true, running: false });
    driver.state = { ready: false, elevated: false, sessionType: "win32", detail: "helper missing" };
    expect(await host.status()).toMatchObject({ available: false, reason: "helper missing" });
  });

  it("dispose tears everything down", async () => {
    const { host, driver, indicator, shortcuts, changeListeners } = setup();
    host.begin("c", "x");
    await host.dispose();
    expect(indicator.dispose).toHaveBeenCalled();
    expect(shortcuts.size).toBe(0);
    expect(changeListeners.size).toBe(0);
    expect(driver.calls).toContain("dispose");
  });
});

describe("permissions, guards and Full access", () => {
  const full = { approval: "full", fullAccessAcknowledged: true } as const;
  const allowClipboard = { ...DEFAULT_COMPUTER_USE.permissions, read_clipboard: "allow", write_clipboard: "allow" } as const;

  it("clipboard follows the per-direction permission and the configured size cap", async () => {
    const readOnly = setup({ settings: { permissions: { ...DEFAULT_COMPUTER_USE.permissions, read_clipboard: "allow" } } });
    await expect(readOnly.host.clipboard.read()).resolves.toBe("orig");
    await expect(readOnly.host.clipboard.write("x")).rejects.toMatchObject({ code: "BLOCKED" });
    const capped = setup({ settings: { permissions: allowClipboard, maxClipboardChars: 100 } });
    await expect(capped.host.clipboard.write("x".repeat(101))).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
    await capped.host.clipboard.write("x".repeat(100));
    const bypass = setup({ settings: { ...full, maxClipboardChars: 100 } });
    await bypass.host.clipboard.write("x".repeat(500));
    await expect(bypass.host.clipboard.read()).resolves.toHaveLength(500);
  });

  it("an unconfirmed Full access stays restricted", async () => {
    const { host } = setup({ settings: { approval: "full" } });
    await expect(host.input({ kind: "key", keys: ["win", "r"] })).rejects.toMatchObject({ code: "BLOCKED" });
    await expect(host.clipboard.read()).rejects.toMatchObject({ code: "BLOCKED" });
  });

  it("the Windows-key and dangerous-chord guards are separate switches and Full access lifts both", async () => {
    const meta = setup({ settings: { blockWinKeys: false } });
    await meta.host.input({ kind: "key", keys: ["win", "r"] });
    expect(meta.driver.calls).toContain("keys press meta+r");
    await expect(meta.host.input({ kind: "key", keys: ["ctrl", "escape"] })).rejects.toMatchObject({ code: "BLOCKED" });
    const chords = setup({ settings: { blockDangerousChords: false } });
    await chords.host.input({ kind: "key", keys: ["ctrl", "escape"] });
    await expect(chords.host.input({ kind: "key", keys: ["win", "r"] })).rejects.toMatchObject({ code: "BLOCKED" });
    const bypass = setup({ settings: full });
    await bypass.host.input({ kind: "key", keys: ["win", "r"] });
    await bypass.host.input({ kind: "key", keys: ["ctrl", "alt", "t"] });
    await bypass.host.input({ kind: "hold", keys: ["alt", "f4"], durationMs: 100 });
    expect(bypass.driver.calls).toEqual(expect.arrayContaining(["keys press meta+r", "keys press ctrl+alt+t", "keys down alt+f4"]));
  });

  it("the emergency-stop chord can never be pressed, even under Full access", async () => {
    const { host, driver } = setup({ settings: full });
    await expect(host.input({ kind: "key", keys: ["ctrl", "alt", "shift", "backspace"] })).rejects.toMatchObject({ code: "BLOCKED" });
    await expect(host.input({ kind: "hold", keys: ["ctrl", "alt", "shift", "backspace"], durationMs: 100 })).rejects.toMatchObject({ code: "BLOCKED" });
    expect(driver.calls.some(c => c.startsWith("keys"))).toBe(false);
  });

  it("password fields are refused unless the guard is off or Full access is active", async () => {
    for (const [settings, refused] of [[{}, true], [{ blockPasswordFields: false }, false], [full, false]] as const) {
      const { host, driver } = setup({ settings });
      driver.password = true;
      const typing = host.input({ kind: "type", text: "hunter2", delayMs: 0 });
      if (refused) await expect(typing).rejects.toMatchObject({ code: "BLOCKED" }); else await typing;
      const pressing = host.input({ kind: "key", keys: ["a"] });
      if (refused) await expect(pressing).rejects.toMatchObject({ code: "BLOCKED" }); else await pressing;
    }
  });

  it("the password guard covers every chord that can insert text (paste, punctuation, space, numpad) and held keys, not only single characters", async () => {
    const { host, driver } = setup();
    driver.password = true;
    for (const keys of [["a"], ["ctrl", "v"], ["shift", "insert"], ["minus"], ["shift", "equal"], ["space"], ["numpad5"], ["add"]]) {
      await expect(host.input({ kind: "key", keys }), keys.join("+")).rejects.toMatchObject({ code: "BLOCKED", message: expect.stringMatching(/password/) });
    }
    await expect(host.input({ kind: "hold", keys: ["a"], durationMs: 100 })).rejects.toMatchObject({ code: "BLOCKED", message: expect.stringMatching(/password/) });
    await expect(host.input({ kind: "hold", keys: ["shift", "insert"], durationMs: 100 })).rejects.toMatchObject({ code: "BLOCKED" });
    expect(driver.calls.some(c => c.startsWith("keys"))).toBe(false);
    // chords that cannot insert text still work (submit, navigate, copy)
    for (const keys of [["enter"], ["left"], ["f5"], ["ctrl", "insert"], ["tab"]]) await host.input({ kind: "key", keys });
    expect(driver.calls.filter(c => c.startsWith("keys press"))).toHaveLength(5);
    // the guard is a setting: off, the paste chord goes through
    const open = setup({ settings: { blockPasswordFields: false } });
    open.driver.password = true;
    await open.host.input({ kind: "key", keys: ["shift", "insert"] });
    expect(open.driver.calls).toContain("keys press shift+insert");
  });

  it("a password check that fails counts as a password field", async () => {
    const { host, driver } = setup();
    driver.list = [win("0x1", "chrome.exe", "Sign in", { x: 0, y: 0, width: 5, height: 5 }, { focused: true })];
    driver.focusedPassword = async () => { throw new Error("helper did not answer"); };
    expect(await host.foreground()).toMatchObject({ app: "chrome.exe", passwordField: true });
  });

  it("targets carry the process image path when the driver reports one, and no path key otherwise", async () => {
    const { host, driver } = setup();
    driver.list = [win("0x1", "notepad.exe", "Untitled", { x: 0, y: 0, width: 5, height: 5 }, { focused: true, path: "C:\\Windows\\System32\\notepad.exe" })];
    expect(await host.foreground()).toMatchObject({ app: "notepad.exe", path: "C:\\Windows\\System32\\notepad.exe" });
    driver.list = [win("0x2", "calc", "Calculator", { x: 0, y: 0, width: 5, height: 5 }, { focused: true })];
    expect("path" in ((await host.foreground()) ?? {})).toBe(false);
  });

  it("launching judges the application launch() really matched, not only the typed text (drivers without resolveApp)", async () => {
    const opens = (d: FakeDriver, resolved: string) => { d.launch = async name => { d.calls.push(`launch ${name}`); d.list = [...d.list, win("0x77", "app.exe", "New", { x: 0, y: 0, width: 5, height: 5 })]; return resolved; }; };
    const { host, driver } = setup();
    opens(driver, "Windows Terminal");
    await expect(host.openApplication("term")).rejects.toMatchObject({ code: "BLOCKED", message: expect.stringMatching(/Shell tool/) });
    const secure = setup();
    opens(secure.driver, "1Password");
    await expect(secure.host.openApplication("pass")).rejects.toMatchObject({ code: "BLOCKED" });
    // the same text that resolves to itself is fine, and so is a harmless match
    const fine = setup();
    opens(fine.driver, "Notepad");
    await fine.host.openApplication("note");
    expect(fine.driver.calls).toContain("launch note");
    const terminals = setup({ settings: { allowTerminals: true } });
    opens(terminals.driver, "Windows Terminal");
    await terminals.host.openApplication("term");
  });

  it("per-call caps follow the settings and fall back to the technical ceilings under Full access", async () => {
    const { host } = setup({ settings: { maxTypeChars: 10, maxHoldSeconds: 1, maxScrollTicks: 2 } });
    await expect(host.input({ kind: "type", text: "x".repeat(11), delayMs: 0 })).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
    await expect(host.input({ kind: "hold", keys: ["a"], durationMs: 2000 })).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
    await expect(host.input({ kind: "scroll", dx: 0, dy: 5 })).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
    const bypass = setup({ settings: { ...full, maxTypeChars: 10, maxScrollTicks: 2 } });
    await bypass.host.input({ kind: "type", text: "x".repeat(200), delayMs: 0 });
    await bypass.host.input({ kind: "scroll", dx: 0, dy: 40 });
    await expect(bypass.host.input({ kind: "type", text: "x".repeat(4001), delayMs: 0 })).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
  });

  it("launching: the launcher guard is a switch and Full access ignores every list", async () => {
    const opens = (d: FakeDriver) => { const launch = d.launch.bind(d); d.launch = async name => { const r = await launch(name); d.list = [...d.list, win("0x77", "app.exe", "New", { x: 0, y: 0, width: 5, height: 5 })]; return r; }; };
    const restricted = setup({ settings: { permissions: { ...DEFAULT_COMPUTER_USE.permissions, open_application: "allow" } } });
    opens(restricted.driver);
    restricted.driver.resolveApp = async () => "SearchHost.exe";
    await expect(restricted.host.openApplication("x")).rejects.toMatchObject({ code: "BLOCKED" });
    const unguarded = setup({ settings: { permissions: { ...DEFAULT_COMPUTER_USE.permissions, open_application: "allow" }, blockLaunchers: false } });
    opens(unguarded.driver);
    unguarded.driver.resolveApp = async () => "SearchHost.exe";
    await unguarded.host.openApplication("x");
    const bypass = setup({ settings: { ...full, deniedApps: ["notepad"] } });
    opens(bypass.driver);
    for (const resolved of ["1Password", "Windows Terminal", "Notepad"]) {
      bypass.driver.resolveApp = async () => resolved;
      await bypass.host.openApplication("x");
      expect(bypass.driver.calls).toContain(`launch ${resolved}`);
    }
  });

  it("the indicator is forced on and flagged under Full access, and the runtime state says so", () => {
    const hidden = setup({ settings: { ...full, showIndicator: false } });
    hidden.host.begin("chat-1", "Working");
    expect(hidden.indicator.show).toHaveBeenCalledWith("Working", expect.anything(), true);
    expect(hidden.states.at(-1)).toMatchObject({ controlling: true, fullAccess: true });
    const normal = setup();
    normal.host.begin("chat-1", "Working");
    expect(normal.states.at(-1)).not.toHaveProperty("fullAccess");
    // switching mode mid-run updates the pill
    normal.indicator.show.mockClear();
    normal.host.applySettings({ ...DEFAULT_COMPUTER_USE, ...full });
    expect(normal.indicator.show.mock.calls.at(-1)?.[2]).toBe(true);
  });

  it("a run applying its own Ask settings over a global Full access gets no Full-access treatment", () => {
    const { host, indicator, states } = setup({ settings: { ...full } });
    host.applySettings({ ...DEFAULT_COMPUTER_USE, approval: "ask", fullAccessAcknowledged: false });
    host.begin("chat-1", "Working");
    expect(indicator.show.mock.calls.at(-1)?.[2]).toBe(false);
    expect(states.at(-1)).not.toHaveProperty("fullAccess");
  });

  it("the inactivity timeout comes from the settings", async () => {
    vi.useFakeTimers();
    try {
      const { host, indicator } = setup({ settings: { inactivityTimeoutSec: 5 }, idleMs: undefined });
      host.begin("chat-1", "x");
      await vi.advanceTimersByTimeAsync(4_000);
      expect(indicator.hide).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_500);
      expect(indicator.hide).toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});

// ---------------------------------------------------------------- items 15-18: unlimited, fast paths, display scope

const second = (over: Partial<ScreenDisplay> = {}) => makeDisplay({ id: "77", primary: false, name: "Side", input: { x: 1920, y: 0, width: 1280, height: 720 }, dip: { x: 1920, y: 0, width: 1280, height: 720 }, capture: { width: 1280, height: 720 }, ...over });
const twoDisplays = () => [makeDisplay(), second()];
const click = (viewId: string, x: number, y: number) => ({ kind: "click" as const, at: { x, y }, viewId, button: "left" as const, count: 1 as const, modifiers: [] });

describe("fast paths", () => {
  it("begin() for the same run keeps the session: no helper reset, indicator, shortcut or state push again", () => {
    const { host, driver, indicator, states, registrations } = setup();
    host.begin("chat-1", "Working");
    const resets = driver.resets, shows = indicator.show.mock.calls.length, regs = registrations(), pushes = states.length;
    host.begin("chat-1", "Working");
    host.begin("chat-1", "Working");
    expect(driver.resets).toBe(resets);
    expect(indicator.show.mock.calls.length).toBe(shows);
    expect(registrations()).toBe(regs);
    expect(states.length).toBe(pushes);
  });
  it("end() followed by begin() creates a new session", () => {
    const { host, indicator } = setup();
    const first = host.begin("chat-1", "Working");
    first.dispose();
    indicator.show.mockClear();
    host.begin("chat-1", "Working");
    expect(indicator.show).toHaveBeenCalledTimes(1);
    expect(host.runtimeState().controlling).toBe(true);
  });
  it("another run is still refused with BUSY", () => {
    const { host } = setup();
    host.begin("chat-1", "Working");
    expect(() => host.begin("chat-2", "Other")).toThrowError(/Another chat/);
  });
  it("applySettings with unchanged settings does not push state or touch the indicator again", () => {
    const { host, states, indicator } = setup();
    host.begin("chat-1", "Working");
    host.applySettings({ ...DEFAULT_COMPUTER_USE }, "chat-1");
    const pushes = states.length, shows = indicator.show.mock.calls.length;
    host.applySettings({ ...DEFAULT_COMPUTER_USE }, "chat-1");
    host.applySettings({ ...DEFAULT_COMPUTER_USE }, "chat-1");
    expect(states.length).toBe(pushes);
    expect(indicator.show.mock.calls.length).toBe(shows);
    host.applySettings({ ...DEFAULT_COMPUTER_USE, showIndicator: false }, "chat-1");
    expect(states.length).toBeGreaterThan(pushes);
  });
  it("instant pointer motion jumps (glide 0) and smooth glides 110 ms", async () => {
    for (const [motion, ms] of [["instant", 0], ["smooth", 110]] as const) {
      const { host, driver } = setup({ settings: { pointerMotion: motion } });
      const { view } = await host.capture(viewReq());
      await host.input(click(view!.viewId, 100, 100));
      expect(driver.calls.find(c => c.startsWith("glide"))).toBe(`glide 150,150 ${ms}`);
    }
  });
  it("viewOnly returns a usable view without grabbing or encoding anything", async () => {
    const { host, frames, driver } = setup();
    const shot = await host.capture(viewReq({ viewOnly: true }));
    expect(shot.view).toMatchObject({ displayId: "1", image: { width: 1280, height: 720 } });
    expect(shot.image.base64).toBe("");
    expect(frames).toHaveLength(0);
    expect(driver.windowsCalls).toBe(0);
    await host.input(click(shot.view!.viewId, 10, 10));
    expect(driver.calls).toContain("button left click 1");
  });
  it("probe returns only a signature (small grab, no windows, no encode)", async () => {
    const { host, frames, driver } = setup();
    const shot = await host.capture(viewReq({ purpose: "probe", thumbnail: false }));
    expect(shot.signature).toBe("sig-a");
    expect(shot.image.base64).toBe("");
    expect(frames[0].encodes).toHaveLength(0);
    expect(frames[0].width).toBeLessThanOrEqual(256);
    expect(driver.windowsCalls).toBe(0);
  });
  it("unlessSignature skips encoding and returns unchanged for an identical screen", async () => {
    const { host, frames } = setup();
    const first = await host.capture(viewReq());
    const same = await host.capture(viewReq({ unlessSignature: first.signature }));
    expect(same.unchanged).toBe(true);
    expect(same.view).toBeUndefined();
    expect(frames.reduce((n, f) => n + f.encodes.length, 0)).toBe(2); // the first capture: image + thumbnail
    const changed = await host.capture(viewReq({ unlessSignature: "sig-other" }));
    expect(changed.unchanged).toBeUndefined();
  });
  it("views grab the screen at about the size the model gets; zoom grabs full resolution", async () => {
    const { host, frames } = setup();
    const { view } = await host.capture(viewReq());
    expect(frames[0].width).toBe(1280);
    await host.capture(viewReq({ purpose: "zoom", viewId: view!.viewId, region: [0, 0, 640, 360] }));
    expect(frames[1].width).toBe(1920);
  });
  it("zoom reuses the last full-resolution grab until an input runs or the layout changes", async () => {
    const { host, frames, changeListeners } = setup();
    const { view } = await host.capture(viewReq());
    const zoom = () => host.capture(viewReq({ purpose: "zoom", viewId: view!.viewId, region: [0, 0, 640, 360] }));
    await zoom(); await zoom();
    expect(frames.filter(f => f.width === 1920)).toHaveLength(1);
    await host.input(click(view!.viewId, 5, 5));
    await zoom();
    expect(frames.filter(f => f.width === 1920)).toHaveLength(2);
    changeListeners.forEach(l => l());
    const fresh = await host.capture(viewReq());
    await host.capture(viewReq({ purpose: "zoom", viewId: fresh.view!.viewId, region: [0, 0, 640, 360] }));
    expect(frames.filter(f => f.width === 1920)).toHaveLength(3);
  });
  it("foreground() is reused by the keyboard input that follows (one lookup, not two)", async () => {
    const { host, driver } = setup();
    driver.list = [win("10", "notepad.exe", "Untitled", { x: 0, y: 0, width: 800, height: 600 }, { focused: true })];
    await host.foreground();
    const looked = driver.fgCalls;
    await host.input({ kind: "key", keys: ["enter"] });
    expect(driver.fgCalls).toBe(looked + 1); // only the result lookup after the key press
    await host.input({ kind: "key", keys: ["enter"] });
    expect(driver.fgCalls).toBe(looked + 3); // no cache after an input: a fresh pre-check and result
  });
  it("prewarm starts the helper, and primes the capturer only once Computer use is enabled", async () => {
    const off = setup({ settings: { enabled: false } });
    await off.host.prewarm?.();
    expect(off.driver.starts).toBeGreaterThan(0);
    expect(off.frames.length).toBe(0);
    const { host, driver, frames } = setup({ settings: { enabled: true } });
    await host.prewarm?.();
    expect(driver.starts).toBeGreaterThan(0);
    expect(frames.length).toBe(1);
  });
});

describe("unlimited limits in the host", () => {
  it("inactivityTimeoutSec 0 never arms the dead-run guard", async () => {
    vi.useFakeTimers();
    try {
      const { host, indicator } = setup({ settings: { inactivityTimeoutSec: 0 }, idleMs: undefined });
      host.begin("chat-1", "x");
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(indicator.hide).not.toHaveBeenCalled();
      expect(host.runtimeState().controlling).toBe(true);
    } finally { vi.useRealTimers(); }
  });
  it("unlimited type length accepts text far above the old ceiling; a finite cap still refuses", async () => {
    const long = "x".repeat(20_000);
    const unlimited = setup({ settings: { maxTypeChars: 0, blockPasswordFields: false } });
    unlimited.driver.list = [win("10", "notepad.exe", "n", { x: 0, y: 0, width: 10, height: 10 }, { focused: true })];
    await unlimited.host.input({ kind: "type", text: long, delayMs: 0 });
    expect(unlimited.driver.calls.filter(c => c.startsWith("type ")).length).toBe(Math.ceil(20_000 / 160));
    const finite = setup({ settings: { maxTypeChars: 100 } });
    await expect(finite.host.input({ kind: "type", text: "y".repeat(101), delayMs: 0 })).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
  });
  it("unlimited scroll ticks allow a large wheel move", async () => {
    const { host, driver } = setup({ settings: { maxScrollTicks: 0 } });
    const { view } = await host.capture(viewReq());
    await host.input({ kind: "scroll", at: { x: 5, y: 5 }, viewId: view!.viewId, dx: 0, dy: 400 });
    expect(driver.calls).toContain("wheel 0,400");
  });
  it("maxEdge 0 captures at native resolution", async () => {
    const { host } = setup();
    const shot = await host.capture(viewReq({ maxEdge: 0 }));
    expect(shot.view!.image).toEqual({ width: 1920, height: 1080 });
  });
});

describe("display scope", () => {
  it("primary scope sees only the primary display, even when another is connected", async () => {
    const { host } = setup({ displays: twoDisplays() });
    const shot = await host.capture(viewReq());
    expect(shot.view).toMatchObject({ displayId: "1", physical: { width: 1920, height: 1080 } });
    expect(shot.view!.regions).toBeUndefined();
    await expect(host.capture(viewReq({ display: "77" }))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("custom scope sees the selected display and unavailable ids fall back to primary", async () => {
    const custom = setup({ displays: twoDisplays(), settings: { displayScope: "custom", displays: ["77"] } });
    expect((await custom.host.capture(viewReq())).view).toMatchObject({ displayId: "77", origin: { x: 1920, y: 0 } });
    const gone = setup({ displays: twoDisplays(), settings: { displayScope: "custom", displays: ["gone"] } });
    expect((await gone.host.capture(viewReq())).view?.displayId).toBe("1");
  });
  it("all displays compose one image over the bounding box with a layout map", async () => {
    const { host, composed } = setup({ displays: twoDisplays(), settings: { displayScope: "all" } });
    const shot = await host.capture(viewReq());
    expect(shot.view).toMatchObject({ displayId: "1+77", origin: { x: 0, y: 0 }, physical: { width: 3200, height: 1080 }, displayIds: ["1", "77"] });
    expect(shot.view!.regions).toEqual([{ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1280, height: 720 }]);
    expect(composed).toHaveLength(1);
    // two shared displays get a wider budget than one
    expect(composed[0].size.width).toBe(2560);
    expect(shot.layout?.map(l => [l.index, l.id, l.primary])).toEqual([[1, "1", true], [2, "77", false]]);
    expect(shot.layout![0].rect).toMatchObject({ x: 0, y: 0 });
    expect(shot.layout![1].rect.x).toBeGreaterThan(shot.layout![0].rect.width - 2);
  });
  it("native resolution composes at the full bounding-box size", async () => {
    const { host, composed } = setup({ displays: twoDisplays(), settings: { displayScope: "all" } });
    await host.capture(viewReq({ maxEdge: 0 }));
    expect(composed[0].size).toEqual({ width: 3200, height: 1080 });
  });
  it("input is confined to the shared displays: gaps of the bounding box, unshared displays and cursor-relative actions", async () => {
    const shared = setup({ displays: twoDisplays(), settings: { displayScope: "all" } });
    const shot = await shared.host.capture(viewReq());
    // the gap below the second display (x > 1920, y > 720) is inside the bounding box but not on any display
    const gapX = Math.round(2500 * shot.view!.image.width / 3200), gapY = Math.round(1000 * shot.view!.image.height / 1080);
    await expect(shared.host.input(click(shot.view!.viewId, gapX, gapY))).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
    await shared.host.input(click(shot.view!.viewId, 10, 10));
    const onlyPrimary = setup({ displays: twoDisplays() });
    const view = (await onlyPrimary.host.capture(viewReq())).view!;
    onlyPrimary.driver.position = { x: 2000, y: 100 };
    await expect(onlyPrimary.host.input({ kind: "scroll", viewId: view.viewId, dx: 0, dy: 3 })).rejects.toMatchObject({ code: "BAD_ARGUMENT" });
    expect((await onlyPrimary.host.cursor(view.viewId)).inView).toBe(false);
  });
  it("windows entirely on an unshared display are not listed", async () => {
    const { host, driver } = setup({ displays: twoDisplays() });
    driver.list = [win("10", "a.exe", "On primary", { x: 100, y: 100, width: 300, height: 300 }), win("11", "b.exe", "On side", { x: 2000, y: 100, width: 300, height: 300 })];
    expect((await host.windows()).map(w => w.title)).toEqual(["On primary"]);
    const shot = await host.capture(viewReq());
    expect(shot.windows.map(w => w.title)).toEqual(["On primary"]);
  });
  it("region captures inside a multi-display view keep the black fill and still compose", async () => {
    const { host, composed } = setup({ displays: twoDisplays(), settings: { displayScope: "all" } });
    const base = await host.capture(viewReq());
    const region = await host.capture(viewReq({ viewId: base.view!.viewId, region: [0, 0, 1280, 432] }));
    expect(region.view!.displayIds).toEqual(["1", "77"]);
    expect(composed.length).toBe(2);
  });
  it("identify labels a display on the indicator and is refused while a run controls the computer", async () => {
    vi.useFakeTimers();
    try {
      const { host, indicator } = setup({ displays: twoDisplays() });
      await host.identifyDisplay?.("77");
      expect(indicator.show).toHaveBeenCalledWith("Display 2", expect.objectContaining({ x: 1920 }));
      await vi.advanceTimersByTimeAsync(200);
      expect(indicator.flash).toHaveBeenCalledWith("Display 2", expect.any(Number));
      await vi.advanceTimersByTimeAsync(2000);
      expect(indicator.hide).toHaveBeenCalled();
      host.begin("chat-1", "x");
      await expect(host.identifyDisplay?.("1")).rejects.toMatchObject({ code: "BUSY" });
      await expect(setup().host.identifyDisplay?.("nope")).rejects.toMatchObject({ code: "NOT_FOUND" });
    } finally { vi.useRealTimers(); }
  });
  it("onDisplaysChanged fires when the layout changes and views are invalidated", async () => {
    const { host, changeListeners } = setup();
    const seen = vi.fn();
    const sub = host.onDisplaysChanged?.(seen);
    changeListeners.forEach(l => l());
    expect(seen).toHaveBeenCalledTimes(1);
    sub?.dispose();
    changeListeners.forEach(l => l());
    expect(seen).toHaveBeenCalledTimes(1);
  });
});

describe("native capture engine", () => {
  const nativeResult = (over: Partial<NonNullable<Awaited<ReturnType<NonNullable<PlatformDriver["capture"]>>>>> = {}) => ({
    signature: "n-1", blank: false, image: { base64: "QUJD", width: 1280, height: 720 }, thumb: { base64: "dA==", width: 800, height: 450 }, ...over,
  });
  const withNative = (impl?: PlatformDriver["capture"], over: Parameters<typeof setup>[0] = {}) => {
    const ctx = setup(over);
    const calls: Array<Parameters<NonNullable<PlatformDriver["capture"]>>[0]> = [];
    ctx.driver.capture = impl ?? (async request => { calls.push(request); return nativeResult(); });
    if (impl) ctx.driver.capture = async request => { calls.push(request); return impl(request); };
    return { ...ctx, calls };
  };

  it("uses the driver capture for views (no Electron grab) and returns the view, thumbnail and signature", async () => {
    const { host, frames, calls } = withNative();
    const shot = await host.capture(viewReq());
    expect(frames).toHaveLength(0);
    expect(calls[0]).toMatchObject({ area: { x: 0, y: 0, width: 1920, height: 1080 }, out: { width: 1280, height: 720 }, quality: 70, thumb: { width: 800, height: 450, quality: 55 } });
    expect(shot.image).toMatchObject({ mime: "image/jpeg", base64: "QUJD", width: 1280, height: 720 });
    expect(shot.thumb?.base64).toBe("dA==");
    expect(shot.signature).toBe("n-1");
    expect(shot.view).toMatchObject({ displayId: "1", physical: { width: 1920, height: 1080 }, image: { width: 1280, height: 720 } });
  });
  it("sends the protected windows as masks and never lists them", async () => {
    const { host, driver, calls } = withNative();
    driver.list = [win("0x1", "notepad.exe", "Untitled", { x: 0, y: 0, width: 500, height: 400 }, { focused: true }), win("0x2", "1password.exe", "1Password", { x: 960, y: 540, width: 480, height: 270 })];
    const shot = await host.capture(viewReq({ mask: [...DEFAULT_BLOCKED_APPS] }));
    expect(calls[0].masks).toEqual([{ x: 960, y: 540, width: 480, height: 270 }]);
    expect(shot.masked).toBe(1);
    expect(shot.windows.map(w => w.app)).toEqual(["notepad.exe"]);
  });
  it("probe asks only for a small signature; unlessSignature passes through and unchanged skips the image", async () => {
    const { host, calls, driver } = withNative(async request => request.signatureOnly ? { signature: "p-1", blank: false } : request.unlessSignature === "same" ? { signature: "same", blank: false, unchanged: true } : nativeResult());
    const probe = await host.capture(viewReq({ purpose: "probe", thumbnail: false }));
    expect(probe.signature).toBe("p-1");
    expect(calls[0]).toMatchObject({ signatureOnly: true });
    expect(calls[0].out.width).toBeLessThanOrEqual(256);
    expect(driver.windowsCalls).toBe(0);
    const unchanged = await host.capture(viewReq({ unlessSignature: "same" }));
    expect(unchanged).toMatchObject({ unchanged: true, signature: "same" });
    expect(unchanged.view).toBeUndefined();
  });
  it("a blank grab or an error falls back to the Electron capturer, and two errors in a row switch the engine off", async () => {
    const blank = withNative(async () => nativeResult({ blank: true }));
    const shot = await blank.host.capture(viewReq());
    expect(shot.image.base64).toBe("QUJD");
    expect(blank.frames.length).toBeGreaterThan(0);
    const broken = withNative(async () => { throw new ComputerError("DRIVER", "boom"); });
    await broken.host.capture(viewReq());
    await broken.host.capture(viewReq());
    const attempts = broken.calls.length;
    await broken.host.capture(viewReq());
    expect(broken.calls.length).toBe(attempts);
    expect(attempts).toBe(2);
  });
  it("re-requests a smaller image when it is over the size ceiling", async () => {
    const big = "A".repeat(7 * 1024 * 1024);
    let n = 0;
    const { host, calls } = withNative(async () => nativeResult({ image: { base64: ++n < 2 ? big : "QUJD", width: 10, height: 10 } }));
    const shot = await host.capture(viewReq());
    expect(shot.image.base64).toBe("QUJD");
    expect(calls).toHaveLength(2);
    expect(calls[1].quality).toBeLessThan(calls[0].quality);
    expect(calls[1].out.width).toBeLessThan(calls[0].out.width);
  });
  it("multi-display views send the shared rectangles as keep, so unshared displays stay black", async () => {
    const { host, calls } = withNative(undefined, { displays: twoDisplays(), settings: { displayScope: "custom", displays: ["1", "77"] } });
    const shot = await host.capture(viewReq());
    expect(calls[0].keep).toEqual([{ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1280, height: 720 }]);
    expect(shot.layout).toHaveLength(2);
    expect(shot.view!.displayIds).toEqual(["1", "77"]);
  });
  it("zoom and region captures use the driver at their own size; viewOnly never captures", async () => {
    const { host, calls, frames } = withNative();
    const view = (await host.capture(viewReq({ viewOnly: true }))).view!;
    expect(calls).toHaveLength(0);
    const zoom = await host.capture(viewReq({ purpose: "zoom", viewId: view.viewId, region: [0, 0, 640, 360] }));
    expect(calls[0].area).toEqual({ x: 0, y: 0, width: 960, height: 540 });
    expect(zoom.view).toBeUndefined();
    expect(frames).toHaveLength(0);
  });
  it("OPENCURSOR_CAPTURE=electron keeps the Electron capturer", async () => {
    process.env.OPENCURSOR_CAPTURE = "electron";
    try {
      const { host, calls, frames } = withNative();
      await host.capture(viewReq());
      expect(calls).toHaveLength(0);
      expect(frames.length).toBeGreaterThan(0);
    } finally { delete process.env.OPENCURSOR_CAPTURE; }
  });
});

// ---------------------------------------------------------------- UAC prompts (SPEC8-uac host wiring)

import type { UacService } from "./uac";
import type { ComputerUacCheckResult, ComputerUacProbe, ComputerUacRespondRequest, ComputerUacRespondResult } from "@opencursor/core/agent/computer/types";

function fakeUac(over: Partial<UacService> = {}): UacService & { disposed: number } {
  let disposed = 0;
  return {
    async probe(): Promise<ComputerUacProbe> { return { kind: "none" }; },
    async capture() { return undefined; },
    async respond(): Promise<ComputerUacRespondResult> { return { ok: true, clicked: "no", decidedBy: "agent", closed: true }; },
    async check(): Promise<ComputerUacCheckResult> { return { ok: true, message: "ok", helper: "idle" }; },
    helperState() { return "idle"; },
    async dispose() { disposed++; },
    get disposed() { return disposed; },
    ...over,
  } as UacService & { disposed: number };
}

describe("UAC prompt host wiring", () => {
  it("delegates probe/respond/check to the injected UacService", async () => {
    const uac = fakeUac({ probe: async () => ({ kind: "consent", helper: "ready", info: { verified: "verified", requestedAt: 1, instance: "a@1" } }) });
    const { host } = setup({ uac });
    expect(await host.uacProbe!()).toMatchObject({ kind: "consent" });
    expect((await host.uacCheck!()).ok).toBe(true);
    const request: ComputerUacRespondRequest = { answer: "no", instance: "a@1", approval: "agent", timeoutMs: 0 };
    expect(await host.uacRespond!(request)).toMatchObject({ ok: true, clicked: "no" });
  });
  it("reports unreachable without a UacService, never throwing", async () => {
    const { host } = setup();
    expect(await host.uacProbe!()).toMatchObject({ kind: "unreachable" });
    expect((await host.uacRespond!({ answer: "no", instance: "x", approval: "agent", timeoutMs: 0 }))).toMatchObject({ ok: false, reason: "unreachable" });
    expect((await host.uacCheck!()).ok).toBe(false);
  });
  it("status() carries the UAC mode and helper state only when a UacService exists", async () => {
    const uac = fakeUac();
    const withUac = setup({ uac, settings: { uacPrompts: "ask", uacAcknowledged: true } }).host;
    const status = await withUac.status();
    expect(status.uac).toMatchObject({ mode: "ask", helper: "idle" });
    const without = setup().host;
    expect((await without.status()).uac).toBeUndefined();
  });
  it("emergency stop disposes the UAC helper", async () => {
    const uac = fakeUac();
    const { host } = setup({ uac });
    await host.emergencyStop("test");
    expect(uac.disposed).toBe(1);
  });
  it("turning UAC prompts off kills a running helper immediately", async () => {
    const uac = fakeUac();
    const { host } = setup({ uac, settings: { uacPrompts: "ask", uacAcknowledged: true } });
    host.applySettings({ ...DEFAULT_COMPUTER_USE, uacPrompts: "off" });
    expect(uac.disposed).toBe(1);
  });
  it("dispose() tears down the UAC service too", async () => {
    const uac = fakeUac();
    const { host } = setup({ uac });
    await host.dispose();
    expect(uac.disposed).toBe(1);
  });
});

describe("UAC prompt capture and elevated launches", () => {
  const consentProbe: ComputerUacProbe = { kind: "consent", helper: "ready", info: { verified: "unknown", requestedAt: 1, instance: "0x1@1" } };
  it("a screenshot while a consent prompt is up is the prompt itself, with its info and no coordinate view", async () => {
    const capture = vi.fn(async () => ({ base64: "UFJPTVBU", width: 640, height: 360 }));
    const uac = fakeUac({ probe: async () => consentProbe, capture });
    const { host, driver } = setup({ uac, settings: { uacPrompts: "ask", uacAcknowledged: true } });
    driver.state = { ready: true, elevated: true, sessionType: "win32" };
    driver.secure = true;
    const shot = await host.capture(viewReq());
    expect(shot.uac).toMatchObject({ instance: "0x1@1" });
    expect(shot.image).toMatchObject({ base64: "UFJPTVBU", width: 640, height: 360 });
    expect(shot.view).toBeUndefined();
    expect(capture).toHaveBeenCalledTimes(1);
  });
  it("without a consent prompt (or with the feature off) the ordinary capture path is used", async () => {
    const capture = vi.fn(async () => ({ base64: "x", width: 1, height: 1 }));
    const uac = fakeUac({ probe: async () => ({ kind: "other-secure", reason: "lock screen" }), capture });
    const { host, driver } = setup({ uac, settings: { uacPrompts: "ask", uacAcknowledged: true } });
    driver.state = { ready: true, elevated: true, sessionType: "win32" };
    driver.secure = true;
    await host.capture(viewReq()).catch(() => undefined);
    expect(capture).not.toHaveBeenCalled();
    const off = setup({ uac: fakeUac({ probe: async () => consentProbe, capture }), settings: { uacPrompts: "off" } });
    off.driver.state = { ready: true, elevated: true, sessionType: "win32" };
    off.driver.secure = true;
    await off.host.capture(viewReq()).catch(() => undefined);
    expect(capture).not.toHaveBeenCalled();
  });
  it("an elevated OpenCursor refuses to open applications (they would inherit its administrator token)", async () => {
    const { host, driver } = setup({ uac: fakeUac(), settings: { uacPrompts: "ask", uacAcknowledged: true } });
    driver.state = { ready: true, elevated: true, sessionType: "win32" };
    await expect(host.openApplication("Notepad")).rejects.toMatchObject({ code: "ELEVATED" });
  });
});

describe("elevated targets are always refused at the host layer", () => {
  it("refuses an elevated window even while OpenCursor itself is elevated (defense in depth under SPEC8-uac)", async () => {
    const { host, driver } = setup({ settings: { uacPrompts: "ask", uacAcknowledged: true } });
    driver.state = { ready: true, elevated: true, sessionType: "win32" };
    const admin = win("0x9", "mmc.exe", "Console", { x: 0, y: 0, width: 100, height: 100 }, { elevated: true });
    driver.list = [admin];
    driver.under = admin;
    await host.capture(viewReq());
    const view = (await host.capture(viewReq())).view!;
    await expect(host.input({ kind: "click", at: { x: 10, y: 10 }, viewId: view.viewId, button: "left", count: 1, modifiers: [] })).rejects.toMatchObject({ code: "ELEVATED" });
  });
});

describe("elevated OpenCursor with UAC prompt handling on", () => {
  it("still drives a normal, non-elevated window", async () => {
    const { host, driver } = setup({ settings: { uacPrompts: "allow", uacAcknowledged: true } });
    driver.state = { ready: true, elevated: true, sessionType: "win32" };
    const normal = win("0x9", "notepad.exe", "Untitled", { x: 0, y: 0, width: 100, height: 100 });
    driver.list = [normal];
    driver.under = normal;
    const view = (await host.capture(viewReq())).view!;
    const result = await host.input({ kind: "click", at: { x: 10, y: 10 }, viewId: view.viewId, button: "left", count: 1, modifiers: [] });
    expect(result.target?.app).toBe("notepad.exe");
  });
});

describe("emergency stop shortcut that cannot be armed", () => {
  it("falls back to a second accelerator and says so in the indicator", () => {
    const taken = new Set(["Ctrl+Alt+Shift+Backspace"]);
    const { host, indicator, shortcuts } = setup({ taken, settings: { emergencyShortcut: "Ctrl+Alt+Shift+Backspace" } });
    host.begin("chat-1", "Working");
    expect([...shortcuts.keys()]).toEqual(["Ctrl+Alt+Shift+F12"]);
    expect(indicator.show).toHaveBeenCalledWith(expect.stringContaining("stop: Ctrl+Alt+Shift+F12"), expect.anything(), false);
  });

  it("refuses to start a session when no shortcut can be armed", () => {
    const taken = new Set(["Ctrl+Alt+Shift+Backspace", "Ctrl+Alt+Shift+F12", "Ctrl+Alt+Shift+Pause"]);
    const { host, indicator } = setup({ taken, settings: { emergencyShortcut: "Ctrl+Alt+Shift+Backspace" } });
    expect(() => host.begin("chat-1", "Working")).toThrowError(/emergency stop shortcut/);
    expect(indicator.show).not.toHaveBeenCalled();
  });

  it("starts normally when the chosen shortcut is free", () => {
    const { host, shortcuts } = setup({ settings: { emergencyShortcut: "Ctrl+Alt+Shift+Backspace" } });
    host.begin("chat-1", "Working");
    expect([...shortcuts.keys()]).toEqual(["Ctrl+Alt+Shift+Backspace"]);
  });
});
