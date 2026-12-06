/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// End-to-end multi-display scenarios: the REAL core Computer tool and the REAL computer host over a FAKE screen with real pixels (3 displays of
// different sizes, scale factors and a negative origin) and a recording input driver. Nothing touches the machine.
// Scope of the claim: compose.ts (blackCanvas, blit, fillBlack) is the production code; the Electron-bound parts of capture.ts (desktopCapturer,
// NativeImage resize, per-display DPI from the OS) cannot run under vitest and are replaced by PixelFrame below. They are covered only on the
// machine's real primary display by the computer-loopback smoke; a real multi-monitor or mixed-DPI rig has not been exercised.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The core tool reads host configuration lazily; no real host adapter exists under vitest.
vi.mock("@opencursor/host", () => ({ workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }), workspaceFolders: [], textDocuments: [] } }));

import { setComputerHost, getComputerHost } from "@opencursor/core/agent/computer/registry";
import { normalizeComputerUse } from "@opencursor/core/agent/computer/settings";
import { resetComputerRuns } from "@opencursor/core/agent/computer/runState";
import { DEFAULT_COMPUTER_USE, type ComputerHost, type ComputerPoint, type ComputerRect, type ComputerRunOptions, type ComputerSize, type ComputerUseConfig, type ComputerWindowInfo } from "@opencursor/core/agent/computer/types";
import { runComputer } from "@opencursor/core/agent/tools/computer";
import type { ToolContext, ToolResult } from "@opencursor/core/agent/tools/types";
import { blackCanvas, blit, fillBlack, type Bitmap } from "./compose";
import type { ComposePart, Frame, ScreenDisplay, ScreenEnv } from "./env";
import { createComputerHost } from "./host";
import { KillSwitch } from "./killSwitch";
import type { DriverState, PlatformDriver } from "./platform";

/** Nearest-neighbour resample of a bitmap region. */
function resample(src: Bitmap, area: ComputerRect, width: number, height: number): Bitmap {
  const out = blackCanvas({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = Math.min(src.width - 1, Math.floor(area.x + (x + 0.5) * area.width / width));
      const sy = Math.min(src.height - 1, Math.floor(area.y + (y + 0.5) * area.height / height));
      const from = (sy * src.width + sx) * 4, to = (y * width + x) * 4;
      for (let k = 0; k < 4; k++) out.data[to + k] = src.data[from + k];
    }
  }
  return out;
}

const encoded: Bitmap[] = [];
class PixelFrame implements Frame {
  constructor(readonly bitmap: Bitmap) {}
  get width() { return this.bitmap.width; }
  get height() { return this.bitmap.height; }
  crop(r: ComputerRect): Frame { return new PixelFrame(resample(this.bitmap, r, Math.max(1, Math.round(r.width)), Math.max(1, Math.round(r.height)))); }
  fill(rects: ComputerRect[]): Frame {
    const b = { ...this.bitmap, data: Buffer.from(this.bitmap.data) };
    fillBlack(b, rects); // the production black-fill routine (compose.ts)
    return new PixelFrame(b);
  }
  encode(size: ComputerSize) {
    encoded.push(resample(this.bitmap, { x: 0, y: 0, width: this.width, height: this.height }, size.width, size.height));
    return { mime: "image/jpeg" as const, base64: "QUJD", width: size.width, height: size.height };
  }
  isBlank() { return false; }
}

const RED = [40, 40, 220], GREEN = [40, 200, 40], BLUE = [220, 60, 40]; // BGR
const colors: Record<string, number[]> = { main: RED, left: GREEN, right: BLUE };
function solid(size: ComputerSize, bgr: number[]): PixelFrame {
  const b = blackCanvas(size);
  for (let i = 0; i < b.data.length; i += 4) { b.data[i] = bgr[0]; b.data[i + 1] = bgr[1]; b.data[i + 2] = bgr[2]; }
  return new PixelFrame(b);
}
const display = (id: string, primary: boolean, input: ComputerRect, scaleFactor: number): ScreenDisplay => ({
  id, primary, name: id, input, scaleFactor,
  dip: { x: Math.round(input.x / scaleFactor), y: Math.round(input.y / scaleFactor), width: Math.round(input.width / scaleFactor), height: Math.round(input.height / scaleFactor) },
  capture: { width: input.width, height: input.height },
});
// Physical desktop pixels. "left" sits at a negative x and starts below the top edge; "right" is a 4K panel at 200% that reaches above the top edge.
const MAIN = display("main", true, { x: 0, y: 0, width: 1920, height: 1080 }, 1);
const LEFT = display("left", false, { x: -1600, y: 100, width: 1600, height: 900 }, 1.25);
const RIGHT = display("right", false, { x: 1920, y: -300, width: 3840, height: 2160 }, 2);
const BBOX_ALL: ComputerRect = { x: -1600, y: -300, width: 7360, height: 2160 };

class Driver implements PlatformDriver {
  name = "e2e";
  state: DriverState = { ready: true, elevated: false, dpi: true, sessionType: "win32" };
  calls: string[] = [];
  position: ComputerPoint = { x: 10, y: 10 };
  win: ComputerWindowInfo = { id: "0x1", pid: 4242, app: "e2e.exe", title: "E2E", bounds: { x: -1600, y: -300, width: 7360, height: 2160 }, focused: true, minimized: false };
  async start() { return this.state; }
  async reset() { /* nothing */ }
  async cursor() { return this.position; }
  async glide(to: ComputerPoint, ms: number) { this.calls.push(`glide ${to.x},${to.y} ${ms}`); this.position = to; }
  async button(b: string, act: string, n = 1) { this.calls.push(`button ${b} ${act} ${n}`); }
  async drag(f: ComputerPoint, t: ComputerPoint) { this.calls.push(`drag ${f.x},${f.y}->${t.x},${t.y}`); this.position = t; }
  async wheel(dx: number, dy: number) { this.calls.push(`wheel ${dx},${dy}`); }
  async type(text: string) { this.calls.push(`type ${text}`); }
  async keys(act: string, keys: string[]) { this.calls.push(`keys ${act} ${keys.join("+")}`); }
  async releaseAll() { /* nothing */ }
  abort() { /* nothing */ }
  async windows() { return [this.win]; }
  async windowAt() { return this.win; }
  async foreground() { return this.win; }
  async focus() { return true; }
  async launch(name: string) { return name; }
  async focusedPassword() { return false; }
  async secureDesktop() { return false; }
  async dispose() { /* nothing */ }
}

interface Rig {
  host: ReturnType<typeof createComputerHost>;
  driver: Driver;
  grabs: string[];
  plug(next: ScreenDisplay[]): void;
  run(input: unknown, override?: Partial<ComputerUseConfig>): Promise<ToolResult>;
  settings: ComputerUseConfig;
}
let previous: ComputerHost | undefined;
let rig: Rig;

function build(initial: ScreenDisplay[]): Rig {
  const driver = new Driver();
  const connected = [...initial];
  const listeners = new Set<() => void>();
  const grabs: string[] = [];
  const screen: ScreenEnv = {
    displays: () => [...connected],
    onChange: l => { listeners.add(l); return { dispose: () => { listeners.delete(l); } }; },
    grab: async (d, hint) => { grabs.push(d.id); return solid(hint?.size ?? d.capture, colors[d.id] ?? RED); },
    compose: (parts: ComposePart[], size: ComputerSize) => {
      const canvas = blackCanvas(size);
      for (const p of parts) {
        const w = Math.max(1, Math.round(p.dest.width)), h = Math.max(1, Math.round(p.dest.height));
        blit(canvas, resample((p.frame as PixelFrame).bitmap, p.src, w, h), Math.round(p.dest.x), Math.round(p.dest.y));
      }
      return new PixelFrame(canvas);
    },
  };
  const host = createComputerHost({
    platform: "win32", driver, screen,
    clipboard: { read: () => "", write: () => undefined },
    audit: { append: () => undefined, list: async () => [], clear: async () => undefined },
    indicator: { show: () => undefined, update: () => undefined, flash: () => undefined, hide: () => undefined, dispose: () => undefined },
    killSwitch: new KillSwitch({ register: () => true, unregister: () => undefined }),
    selfPids: () => [], permissions: () => ({ screen: "n/a", accessibility: "n/a" }), pickFolder: async () => undefined, onState: () => undefined, smoke: true,
  });
  const r: Rig = {
    host, driver, grabs,
    plug(next) { connected.splice(0, connected.length, ...next); for (const l of [...listeners]) l(); },
    settings: normalizeComputerUse({ ...DEFAULT_COMPUTER_USE, enabled: true, approval: "auto", autoScreenshot: "off", stepDelayMs: 0 }),
    async run(input, override) {
      if (override) r.settings = normalizeComputerUse({ ...r.settings, ...override });
      if (typeof input === "object" && input && ["screenshot", "zoom"].includes((input as { action?: string }).action ?? "")) mark = encoded.length;
      const opts: ComputerRunOptions = { runKey: "e2e", getSettings: () => r.settings, requestConsent: async () => "once", stopRun: () => undefined, vision: true };
      return runComputer(input, undefined, { todos: [], computer: opts } as ToolContext);
    },
  };
  setComputerHost(host as ComputerHost);
  return r;
}

const pixel = (bitmap: Bitmap, x: number, y: number): number[] => { const i = (Math.round(y) * bitmap.width + Math.round(x)) * 4; return [bitmap.data[i], bitmap.data[i + 1], bitmap.data[i + 2]]; };
const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 2);
// The model image of the latest screenshot: the largest bitmap encoded since it started (the chat thumbnail is encoded too, and is smaller).
let mark = 0;
const lastImage = () => encoded.slice(mark).reduce((best, b) => b.width * b.height >= best.width * best.height ? b : best);
const glides = (d: Driver) => d.calls.filter(c => c.startsWith("glide")).map(c => c.slice(6).split(" ")[0].split(",").map(Number));
const inputCalls = (d: Driver) => d.calls.filter(c => c.startsWith("glide") || c.startsWith("button") || c.startsWith("wheel"));
const toImagePoint = (bbox: ComputerRect, image: ComputerSize, p: ComputerPoint): ComputerPoint =>
  ({ x: Math.round((p.x - bbox.x) * image.width / bbox.width), y: Math.round((p.y - bbox.y) * image.height / bbox.height) });
const clickAt = (q: ComputerPoint) => ({ action: "left_click", coordinate: [q.x, q.y] });

beforeEach(() => { previous = getComputerHost(); encoded.length = 0; mark = 0; resetComputerRuns(); rig = build([MAIN, LEFT, RIGHT]); });
afterEach(() => { resetComputerRuns(); setComputerHost(previous); void rig.host.dispose(); });

describe("multi-display end to end (3 displays, negative origin, mixed scale factors)", () => {
  it("Primary: one display, the others are neither captured nor listed", async () => {
    const shot = await rig.run({ action: "screenshot" }, { displayScope: "primary" });
    expect(shot.output).toContain("1920x1080");
    expect(rig.grabs).toEqual(["main"]);
    expect(lastImage().width).toBeLessThanOrEqual(1280);
    const listed = await rig.run({ action: "list_displays" });
    expect(listed.output.split("\n").filter(l => /^\d+\. id /.test(l))).toHaveLength(1);
    await expect(rig.host.capture({ maxEdge: 1280, quality: 70, purpose: "view", mask: [], thumbnail: false, display: "left" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("All: one montage over the bounding box, right colour per display, black in the gaps, map line in the text", async () => {
    const shot = await rig.run({ action: "screenshot" }, { displayScope: "all" });
    expect(shot.output).toContain("7360x2160");
    expect(shot.output).toMatch(/Displays in this image \(black = not shared\)/);
    const img = lastImage();
    const at = (p: ComputerPoint) => { const q = toImagePoint(BBOX_ALL, img, p); return pixel(img, q.x, q.y); };
    expect(img.width).toBe(2560); // two shared displays get twice the single-display edge budget
    expect(near(at({ x: 960, y: 540 }), RED)).toBe(true);
    expect(near(at({ x: -800, y: 500 }), GREEN)).toBe(true);
    expect(near(at({ x: 3800, y: 800 }), BLUE)).toBe(true);
    // inside the bounding box but on no display: below the left panel, above it, under the main display
    expect(near(at({ x: -800, y: 1500 }), [0, 0, 0])).toBe(true);
    expect(near(at({ x: -800, y: 20 }), [0, 0, 0])).toBe(true);
    expect(near(at({ x: 960, y: 1400 }), [0, 0, 0])).toBe(true);
    expect([...rig.grabs].sort()).toEqual(["left", "main", "right"]);
    const listed = await rig.run({ action: "list_displays" });
    expect(listed.output.split("\n").filter(l => /^\d+\. id /.test(l))).toHaveLength(3);
  });

  it("All: every click lands on the physical pixel of the display it was aimed at (per-display DPI, negative origin)", async () => {
    await rig.run({ action: "screenshot" }, { displayScope: "all" });
    const img = lastImage();
    const tolerance = Math.ceil(BBOX_ALL.width / img.width) + 1;
    const targets: Array<[string, ComputerPoint, ScreenDisplay]> = [
      ["main", { x: 960, y: 540 }, MAIN], ["left", { x: -1200, y: 400 }, LEFT], ["left-edge", { x: -1590, y: 110 }, LEFT],
      ["right", { x: 4000, y: 700 }, RIGHT], ["right-above-origin", { x: 2000, y: -250 }, RIGHT],
    ];
    for (const [name, phys, owner] of targets) {
      rig.driver.calls.length = 0;
      const result = await rig.run(clickAt(toImagePoint(BBOX_ALL, img, phys)));
      expect(result.output, name).not.toMatch(/^error/i);
      const [hit] = glides(rig.driver);
      expect(Math.abs(hit[0] - phys.x), `${name} x`).toBeLessThanOrEqual(tolerance);
      expect(Math.abs(hit[1] - phys.y), `${name} y`).toBeLessThanOrEqual(tolerance);
      const o = owner.input;
      expect(hit[0] >= o.x && hit[0] < o.x + o.width && hit[1] >= o.y && hit[1] < o.y + o.height, `${name} stays on ${owner.id}`).toBe(true);
    }
  });

  it("All: a click in a gap of the bounding box is refused and nothing reaches the driver", async () => {
    await rig.run({ action: "screenshot" }, { displayScope: "all" });
    rig.driver.calls.length = 0;
    const result = await rig.run(clickAt(toImagePoint(BBOX_ALL, lastImage(), { x: -800, y: 1500 })));
    expect(result.output).toMatch(/display that is not shared with the agent/);
    expect(inputCalls(rig.driver)).toEqual([]);
  });

  it("Custom [left, right]: the unselected main display inside the bounding box is solid black and clicks on it are refused", async () => {
    const shot = await rig.run({ action: "screenshot" }, { displayScope: "custom", displays: ["left", "right"] });
    expect(shot.output).toContain("7360x2160");
    const img = lastImage();
    const at = (p: ComputerPoint) => { const q = toImagePoint(BBOX_ALL, img, p); return pixel(img, q.x, q.y); };
    expect(near(at({ x: -800, y: 500 }), GREEN)).toBe(true);
    expect(near(at({ x: 3800, y: 800 }), BLUE)).toBe(true);
    // the whole main display lies inside the bounding box and must be black: sample a grid, not only the centre
    for (const x of [20, 500, 960, 1400, 1900]) for (const y of [20, 300, 540, 800, 1060]) expect(near(at({ x, y }), [0, 0, 0]), `main (${x},${y}) is black`).toBe(true);
    expect(rig.grabs).not.toContain("main");
    rig.driver.calls.length = 0;
    const refused = await rig.run(clickAt(toImagePoint(BBOX_ALL, img, { x: 960, y: 540 })));
    expect(refused.output).toMatch(/display that is not shared with the agent/);
    expect(inputCalls(rig.driver)).toEqual([]);
    await rig.run(clickAt(toImagePoint(BBOX_ALL, img, { x: -800, y: 500 })));
    expect(glides(rig.driver)).toHaveLength(1);
  });

  it("cursor-relative actions are refused while the real cursor sits on an unshared display", async () => {
    await rig.run({ action: "screenshot" }, { displayScope: "custom", displays: ["left", "right"] });
    rig.driver.position = { x: 500, y: 500 }; // on main, which is not shared
    // With the unknown-window policy rule off, the host's own display confinement is the only thing standing between the cursor and the wheel.
    rig.driver.calls.length = 0;
    const host = await rig.run({ action: "scroll", scroll_direction: "down", scroll_amount: 3 }, { requireKnownWindow: false });
    expect(host.output).toMatch(/display that is not shared with the agent/);
    expect(rig.driver.calls.filter(c => c.startsWith("wheel"))).toEqual([]);
    // With the default policy the same action is refused earlier (the cursor is outside the view, so the receiving window is unknown).
    const policy = await rig.run({ action: "scroll", scroll_direction: "down", scroll_amount: 3 }, { requireKnownWindow: true });
    expect(policy.output).toMatch(/could not identify the window|not shared/);
    expect(rig.driver.calls.filter(c => c.startsWith("wheel"))).toEqual([]);
  });

  it("a screenshot of one display of the All scope uses that display's own coordinate system", async () => {
    await rig.run({ action: "screenshot", display: "left" }, { displayScope: "all" });
    const img = lastImage();
    expect(rig.grabs[rig.grabs.length - 1]).toBe("left");
    rig.driver.calls.length = 0;
    await rig.run(clickAt({ x: Math.floor(img.width / 2), y: Math.floor(img.height / 2) }));
    const [hit] = glides(rig.driver);
    const slack = Math.ceil(LEFT.input.width / img.width) + 1;
    expect(Math.abs(hit[0] - (LEFT.input.x + LEFT.input.width / 2))).toBeLessThanOrEqual(slack);
    expect(Math.abs(hit[1] - (LEFT.input.y + LEFT.input.height / 2))).toBeLessThanOrEqual(slack);
  });

  describe("hot-plug", () => {
    it("a selected display disappearing invalidates the old view and the next screenshot shrinks to what is left; it returns with the monitor", async () => {
      const first = await rig.run({ action: "screenshot" }, { displayScope: "custom", displays: ["left", "right"] });
      expect(first.output).toContain("7360x2160");
      const staleImage = lastImage();
      rig.plug([MAIN, LEFT]); // the 4K panel is unplugged
      rig.driver.calls.length = 0;
      const stale = await rig.run(clickAt({ x: Math.floor(staleImage.width / 10), y: Math.floor(staleImage.height / 2) }));
      expect(stale.output).toMatch(/out of date/);
      expect(inputCalls(rig.driver)).toEqual([]);
      const second = await rig.run({ action: "screenshot" });
      expect(second.output).toContain("1600x900");
      expect(near(pixel(lastImage(), 10, 10), GREEN)).toBe(true);
      expect(rig.grabs.slice(-1)).toEqual(["left"]);
      // both selected displays vanish: fall back to the primary display, never to "everything"
      rig.plug([MAIN]);
      const third = await rig.run({ action: "screenshot" });
      expect(third.output).toContain("1920x1080");
      expect(near(pixel(lastImage(), 10, 10), RED)).toBe(true);
      // the monitors come back: the saved selection is honoured again
      rig.plug([MAIN, LEFT, RIGHT]);
      const fourth = await rig.run({ action: "screenshot" });
      expect(fourth.output).toContain("7360x2160");
    });

    it("the primary display changing between screenshot and click never sends input to an unshared display", async () => {
      await rig.run({ action: "screenshot" }, { displayScope: "primary" });
      const img = lastImage();
      rig.plug([{ ...LEFT, primary: true }, RIGHT]); // main is unplugged; left becomes the primary
      rig.driver.calls.length = 0;
      const result = await rig.run(clickAt({ x: Math.floor(img.width / 2), y: Math.floor(img.height / 2) }));
      expect(result.output).toMatch(/out of date|not shared with the agent/);
      expect(inputCalls(rig.driver)).toEqual([]);
    });
  });
});
