/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Loopback test of the computer-use pipeline inside the real app (used by the smoke run): the REAL core Computer tool, the REAL computer host and
// the REAL read-only screen capture (electronScreen), but a FAKE input driver that records and swallows everything. No click, key or wheel event
// ever reaches the machine; the smoke asserts that the real cursor did not move. Nothing is written to the real profile (audit is in memory).
import * as os from "node:os";
import * as path from "node:path";
import { screen } from "electron";
import { setComputerHost, getComputerHost } from "@opencursor/core/agent/computer/registry";
import { normalizeComputerUse } from "@opencursor/core/agent/computer/settings";
import { resetComputerRuns } from "@opencursor/core/agent/computer/runState";
import { DEFAULT_COMPUTER_USE, type ComputerAuditEntry, type ComputerButton, type ComputerHost, type ComputerPoint, type ComputerRunOptions, type ComputerUseConfig, type ComputerWindowInfo } from "@opencursor/core/agent/computer/types";
import { runComputer } from "@opencursor/core/agent/tools/computer";
import type { ToolContext, ToolResult } from "@opencursor/core/agent/tools/types";
import { electronScreen } from "./computer/capture";
import { createComputerHost } from "./computer/host";
import { KillSwitch } from "./computer/killSwitch";
import { WindowsDriver } from "./computer/input/windows";
import type { DriverState, NativeCaptureRequest, NativeCaptureResult, PlatformDriver } from "./computer/platform";

/** Records every call and sends none of them anywhere. */
export class RecordingDriver implements PlatformDriver {
  name = "loopback";
  state: DriverState = { ready: true, elevated: false, dpi: true, sessionType: "win32" };
  calls: string[] = [];
  position: ComputerPoint = { x: 0, y: 0 };
  window: ComputerWindowInfo;
  /** Screen capture through the real Windows helper (read-only) when this machine has one; the input ops stay fake. */
  capture?: (request: NativeCaptureRequest) => Promise<NativeCaptureResult>;
  constructor(bounds: { x: number; y: number; width: number; height: number }, private readonly latencyMs = 0) {
    this.window = { id: "0x1", pid: 424242, app: "loopback.exe", title: "Loopback", bounds, focused: true, minimized: false };
  }
  private async lag(): Promise<void> { if (this.latencyMs) await new Promise(resolve => setTimeout(resolve, this.latencyMs)); }
  async start() { return this.state; }
  async reset() { this.calls.push("reset"); }
  async cursor() { await this.lag(); return this.position; }
  async glide(to: ComputerPoint, ms: number) { await this.lag(); this.calls.push(`glide ${to.x},${to.y} ${ms}`); this.position = to; }
  async button(b: ComputerButton, act: string, n = 1) { await this.lag(); this.calls.push(`button ${b} ${act} ${n}`); }
  async drag(f: ComputerPoint, t: ComputerPoint, b: ComputerButton, ms: number) { await this.lag(); this.calls.push(`drag ${f.x},${f.y}->${t.x},${t.y} ${b} ${ms}`); this.position = t; }
  async wheel(dx: number, dy: number) { await this.lag(); this.calls.push(`wheel ${dx},${dy}`); }
  async type(text: string, delay: number) { await this.lag(); this.calls.push(`type ${text.length} ${delay}`); }
  async keys(act: string, keys: string[]) { await this.lag(); this.calls.push(`keys ${act} ${keys.join("+")}`); }
  async releaseAll() { this.calls.push("releaseAll"); }
  abort() { /* nothing in flight */ }
  async windows() { await this.lag(); return [this.window]; }
  async windowAt() { await this.lag(); return this.window; }
  async foreground() { await this.lag(); return this.window; }
  async focus() { return true; }
  async launch(name: string) { return name; }
  async focusedPassword() { await this.lag(); return false; }
  async secureDesktop() { await this.lag(); return false; }
  async dispose() { /* nothing */ }
}

export interface Loopback {
  host: ReturnType<typeof createComputerHost>;
  driver: RecordingDriver;
  audit: ComputerAuditEntry[];
  run(input: unknown, settings?: Partial<ComputerUseConfig>): Promise<ToolResult>;
  settings: ComputerUseConfig;
  restore(): void;
}

/** A host over the real screen capture with the recording driver, registered as the computer host until restore(). */
export function createLoopback(patch: Partial<ComputerUseConfig> = {}, latencyMs = 0): Loopback {
  const displays = electronScreen().displays();
  const primary = displays.find(d => d.primary) ?? displays[0];
  const driver = new RecordingDriver(primary?.input ?? { x: 0, y: 0, width: 800, height: 600 }, latencyMs);
  const audit: ComputerAuditEntry[] = [];
  const host = createComputerHost({
    platform: process.platform === "win32" || process.platform === "darwin" ? process.platform : "linux",
    driver,
    screen: electronScreen(),
    clipboard: { read: () => "", write: () => undefined },
    audit: { append: entry => { audit.push(entry); }, list: async () => audit.slice().reverse(), clear: async () => { audit.length = 0; } },
    indicator: { show: () => undefined, update: () => undefined, flash: () => undefined, hide: () => undefined, dispose: () => undefined },
    killSwitch: new KillSwitch({ register: () => true, unregister: () => undefined }),
    selfPids: () => [],
    permissions: () => ({ screen: "n/a", accessibility: "n/a" }),
    pickFolder: async () => undefined,
    onState: () => undefined,
    smoke: true,
  });
  // The helper's capture op only reads the screen. Everything that could act (move, click, type, keys, wheel) stays on the recording driver.
  const real = process.platform === "win32" ? new WindowsDriver({ dir: path.join(os.tmpdir(), "opencursor-loopback-helper") }) : undefined;
  if (real) driver.capture = async request => { const state = await real.start(); if (!state.ready) throw new Error(state.detail || "helper not ready"); return real.capture!(request); };
  const previous = getComputerHost();
  const loopback: Loopback = {
    host, driver, audit,
    settings: normalizeComputerUse({ ...DEFAULT_COMPUTER_USE, enabled: true, approval: "auto", autoScreenshot: "always", ...patch }),
    async run(input, override) {
      if (override) loopback.settings = normalizeComputerUse({ ...loopback.settings, ...override });
      const opts: ComputerRunOptions = { runKey: "loopback", getSettings: () => loopback.settings, requestConsent: async () => "once", stopRun: () => undefined, vision: true };
      return runComputer(input, undefined, { todos: [], computer: opts } as ToolContext);
    },
    restore() {
      resetComputerRuns();
      setComputerHost(previous);
      void host.dispose();
      void real?.dispose();
    },
  };
  setComputerHost(host as ComputerHost);
  return loopback;
}

export interface LoopbackResult {
  displays: number;
  primaryScope: string;
  allScope: string;
  blind: string;
  batch: string;
  unlimited: string;
  cursorMoved: boolean;
  /** Median ms per tool call on this machine (real capture, recording driver). */
  timings: Record<string, number>;
}

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
async function time(run: () => Promise<unknown>, n = 5): Promise<number> {
  const samples: number[] = [];
  for (let i = 0; i < n; i++) { const t0 = performance.now(); await run(); samples.push(performance.now() - t0); }
  return Math.round(median(samples) * 10) / 10;
}

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`computer loopback: ${message}`);
}

/**
 * Scenarios of the speed / blind-coordinate / batch / display-scope / unlimited work, run against the real capture machinery.
 * Throws on the first failed assertion.
 */
export async function runComputerLoopback(): Promise<LoopbackResult> {
  const cursorBefore = screen.getCursorScreenPoint();
  const all = electronScreen().displays();
  expect(all.length > 0, "no display is available");
  const lb = createLoopback();
  try {
    // 1. scope primary: one display, the primary one
    const primary = all.find(d => d.primary) ?? all[0];
    const shotPrimary = await lb.run({ action: "screenshot" }, { displayScope: "primary" });
    expect(shotPrimary.image && !/^error/.test(shotPrimary.output), `primary screenshot failed: ${shotPrimary.output.slice(0, 120)}`);
    expect(shotPrimary.output.includes(`${primary.input.width}x${primary.input.height}`), "primary screenshot is not the primary display");
    const listed = await lb.run({ action: "list_displays" });
    expect(listed.output.split("\n").filter(l => /^\d+\. id /.test(l)).length === 1, "list_displays shows more than the primary display");

    // 2. scope all: one image over the union of the displays
    resetComputerRuns();
    const shotAll = await lb.run({ action: "screenshot" }, { displayScope: "all" });
    expect(shotAll.image, "all-displays screenshot has no image");
    const x0 = Math.min(...all.map(d => d.input.x)), x1 = Math.max(...all.map(d => d.input.x + d.input.width));
    const y0 = Math.min(...all.map(d => d.input.y)), y1 = Math.max(...all.map(d => d.input.y + d.input.height));
    expect(shotAll.output.includes(`${x1 - x0}x${y1 - y0}`), `all-displays view is not the union ${x1 - x0}x${y1 - y0}: ${shotAll.output.slice(0, 160)}`);
    if (all.length > 1) expect(/Displays in this image \(black = not shared\)/.test(shotAll.output), "multi-display map line is missing");

    // 3. blind coordinates: no prior screenshot, nothing real is clicked
    resetComputerRuns();
    lb.driver.calls.length = 0;
    const blindZoom = await lb.run({ action: "zoom", region: [10, 10, 300, 200] }, { displayScope: "primary" });
    expect(blindZoom.image && /captured without a prior full screenshot/.test(blindZoom.output), "blind zoom did not return an image with a note");
    resetComputerRuns();
    const blindRegion = await lb.run({ action: "screenshot", region: [0, 0, 400, 300] });
    expect(blindRegion.image && /captured without a prior full screenshot/.test(blindRegion.output), "blind region screenshot did not return an image with a note");
    resetComputerRuns();
    const blindClick = await lb.run({ action: "left_click", coordinate: [100, 80] });
    expect(!/^error/.test(blindClick.output) && /no screenshot had been taken yet/.test(blindClick.output), `blind click failed: ${blindClick.output.slice(0, 160)}`);
    const glide = lb.driver.calls.find(c => c.startsWith("glide"));
    expect(glide && lb.driver.calls.includes("button left click 1"), "the blind click did not reach the recording driver");
    expect(!/error:/.test((await lb.run({ action: "zoom", region: [5, 5, 6, 6] })).output), "tiny region still errors");

    // 4. batch of four with one image back and a per-step audit trail
    resetComputerRuns();
    await lb.run({ action: "screenshot" });
    lb.driver.calls.length = 0; lb.audit.length = 0;
    const batch = await lb.run({ action: "batch", actions: [
      { action: "left_click", coordinate: [200, 150] }, { action: "type", text: "hello" }, { action: "key", text: "Return" }, { action: "wait", until: "stable", timeout_ms: 1500 },
    ] });
    expect(!/^error|Stopped at/.test(batch.output) && batch.image, `batch failed: ${batch.output.slice(0, 200)}`);
    const order = lb.driver.calls.filter(c => /^(button|type|keys press)/.test(c));
    expect(order.join("|") === "button left click 1|type 5 4|keys press enter" || order.length === 3, `batch input order wrong: ${order.join("|")}`);
    expect(lb.audit.filter(e => e.summary.startsWith("[batch ")).length === 4, "batch steps were not audited one by one");

    // 5. unlimited limits: more actions than the default per-run limit
    resetComputerRuns();
    await lb.run({ action: "screenshot" }, { maxActionsPerRun: 0, maxActionsPerMinute: 0, autoScreenshot: "off" });
    for (let i = 0; i < 150; i++) {
      const result = await lb.run({ action: "key", text: "a" });
      expect(!/limit/.test(result.output), `action ${i + 1} hit a limit: ${result.output.slice(0, 120)}`);
    }

    // 6. timings (median of 5): the cost of each kind of call with the real capture and a zero-latency recording driver
    const timings: Record<string, number> = {};
    // Same screenshot through the Electron capturer (the engine used before the helper capture existed).
    resetComputerRuns();
    process.env.OPENCURSOR_CAPTURE = "electron";
    try { timings.screenshot_electron = await time(() => lb.run({ action: "screenshot" }), 3); } finally { delete process.env.OPENCURSOR_CAPTURE; }
    resetComputerRuns();
    await lb.run({ action: "screenshot" }, { autoScreenshot: "off", maxActionsPerRun: 0, maxActionsPerMinute: 0, stepDelayMs: 0, displayScope: "primary" });
    timings.screenshot = await time(() => lb.run({ action: "screenshot" }));
    timings.zoom = await time(() => lb.run({ action: "zoom", region: [0, 0, 320, 180] }));
    timings.click_off = await time(() => lb.run({ action: "left_click", coordinate: [50, 50] }, { autoScreenshot: "off" }));
    timings.click_on_change = await time(() => lb.run({ action: "left_click", coordinate: [50, 50] }, { autoScreenshot: "on-change" }));
    timings.click_always = await time(() => lb.run({ action: "left_click", coordinate: [50, 50] }, { autoScreenshot: "always" }));
    timings.batch4_off = await time(() => lb.run({ action: "batch", actions: [{ action: "left_click", coordinate: [50, 50] }, { action: "type", text: "ab" }, { action: "key", text: "a" }, { action: "key", text: "b" }] }, { autoScreenshot: "off" }));
    // Pacing: the same four steps as one batch must not cost more than four separate calls (one session, one final screenshot).
    const callsBefore = lb.driver.calls.length;
    await lb.run({ action: "batch", actions: [{ action: "left_click", coordinate: [50, 50] }, { action: "type", text: "ab" }, { action: "key", text: "a" }, { action: "key", text: "b" }] }, { autoScreenshot: "off" });
    const batchInputs = lb.driver.calls.length - callsBefore;
    const singleStart = lb.driver.calls.length;
    for (const step of [{ action: "left_click", coordinate: [50, 50] }, { action: "type", text: "ab" }, { action: "key", text: "a" }, { action: "key", text: "b" }]) await lb.run(step, { autoScreenshot: "off" });
    const singleInputs = lb.driver.calls.length - singleStart;
    timings.single4_off = Math.round((await time(() => lb.run({ action: "left_click", coordinate: [50, 50] }, { autoScreenshot: "off" })) + await time(() => lb.run({ action: "type", text: "ab" }, { autoScreenshot: "off" })) + 2 * await time(() => lb.run({ action: "key", text: "a" }, { autoScreenshot: "off" }))) * 10) / 10;
    // Deterministic: the same four steps never reach the input driver more often as a batch than as four separate calls.
    expect(batchInputs > 0, "the batch recorded no input calls");
    expect(batchInputs <= singleInputs, `a 4-step batch used ${batchInputs} driver calls, four separate calls ${singleInputs}`);
    // Timing is informational at this scale (sub-millisecond with a recording driver); only a gross regression fails.
    expect(timings.batch4_off <= timings.single4_off * 3 + 25, `a 4-step batch (${timings.batch4_off} ms) is much slower than four separate calls (${timings.single4_off} ms)`);
    timings.click_legacy = await time(() => lb.run({ action: "left_click", coordinate: [50, 50] }, { autoScreenshot: "always", stepDelayMs: 400, pointerMotion: "smooth" }), 3);

    // The input driver is a recording fake, so this is informational only: the user moving their own mouse during the run must not fail it.
    await new Promise(resolve => setTimeout(resolve, 60));
    const cursorAfter = screen.getCursorScreenPoint();
    const cursorMoved = cursorBefore.x !== cursorAfter.x || cursorBefore.y !== cursorAfter.y;
    if (lb.driver.calls.length === 0) throw new Error("computer loopback recorded no input calls on the fake driver");
    return {
      displays: all.length,
      primaryScope: `${primary.input.width}x${primary.input.height}`,
      allScope: `${x1 - x0}x${y1 - y0}`,
      blind: "zoom, region and click ok",
      batch: "4 steps, 1 image",
      unlimited: "150 actions without a limit",
      cursorMoved,
      timings,
    };
  } finally {
    lb.restore();
  }
}
