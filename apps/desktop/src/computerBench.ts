/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Latency benchmark of the computer-use pipeline (run through scripts/computer-bench.cjs, plain node, no Electron).
//
// LOOPBACK / FAKE ONLY: the real core Computer tool and the real computer host run over a fake screen (synthetic frames with a modelled capture
// cost) and a fake input driver (records, swallows, models the per-call round trip of the resident helper). Nothing touches the machine.
//
// "after" = the current defaults (no pause, instant pointer, screenshot only when changed, scaled early grab). "before" is an emulation of the old
// behaviour using the settings that still exist (400 ms pause, smooth pointer, screenshot after every action, full-size grab); the old extra helper
// round trips and per-action session re-open are not reproduced, so the real before/after gap is larger than shown.
import { setComputerHost } from "@opencursor/core/agent/computer/registry";
import { normalizeComputerUse } from "@opencursor/core/agent/computer/settings";
import { resetComputerRuns } from "@opencursor/core/agent/computer/runState";
import { DEFAULT_COMPUTER_USE, type ComputerButton, type ComputerPoint, type ComputerRunOptions, type ComputerUseConfig, type ComputerWindowInfo } from "@opencursor/core/agent/computer/types";
import { runComputer } from "@opencursor/core/agent/tools/computer";
import type { ToolContext } from "@opencursor/core/agent/tools/types";
import { createComputerHost } from "./computer/host";
import type { ComposePart, Frame, GrabHint, ScreenDisplay, ScreenEnv } from "./computer/env";
import { KillSwitch } from "./computer/killSwitch";
import type { DriverState, PlatformDriver } from "./computer/platform";

const HELPER_MS = Number(process.env.OPENCURSOR_BENCH_HELPER_MS ?? 8);
/** Modelled screen grab cost per megapixel and JPEG encode cost per megapixel, ms. */
const GRAB_MS_PER_MP = Number(process.env.OPENCURSOR_BENCH_GRAB_MS_PER_MP ?? 9);
const ENCODE_MS_PER_MP = Number(process.env.OPENCURSOR_BENCH_ENCODE_MS_PER_MP ?? 14);
const RUNS = Number(process.env.OPENCURSOR_BENCH_RUNS ?? 30);
const WARMUP = 3;

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const mp = (w: number, h: number) => (w * h) / 1_000_000;

class SyntheticFrame implements Frame {
  constructor(readonly width: number, readonly height: number, private readonly sig = "frame") {}
  crop(rect: { width: number; height: number }): Frame { return new SyntheticFrame(Math.round(rect.width), Math.round(rect.height), this.sig); }
  fill(): Frame { return this; }
  encode(size: { width: number; height: number }, quality: number) {
    const until = performance.now() + mp(size.width, size.height) * ENCODE_MS_PER_MP;
    while (performance.now() < until) { /* modelled CPU cost of resize + JPEG */ }
    return { mime: "image/jpeg" as const, base64: "QUJD".repeat(Math.max(1, Math.round(mp(size.width, size.height) * 40 * quality / 70))), width: size.width, height: size.height };
  }
  isBlank() { return false; }
  signature() { return this.sig; }
}

function syntheticScreen(displays: ScreenDisplay[], legacyGrab: boolean): ScreenEnv {
  // Every grab has a new signature, like a screen that changes after each input: "screenshot only if changed" then really returns an image.
  let grabs = 0;
  return {
    displays: () => displays,
    onChange: () => ({ dispose() { /* static layout */ } }),
    async grab(display: ScreenDisplay, hint?: GrabHint) {
      const size = legacyGrab || !hint ? display.capture : hint.size;
      await wait(mp(size.width, size.height) * GRAB_MS_PER_MP);
      return new SyntheticFrame(size.width, size.height, `frame ${grabs++}`);
    },
    compose: (_parts: ComposePart[], size) => new SyntheticFrame(size.width, size.height),
  };
}

class CountingDriver implements PlatformDriver {
  name = "bench";
  state: DriverState = { ready: true, elevated: false, dpi: true, sessionType: "win32" };
  calls = 0;
  position: ComputerPoint = { x: 0, y: 0 };
  readonly window: ComputerWindowInfo = { id: "0x1", pid: 1, app: "bench.exe", title: "Bench", bounds: { x: 0, y: 0, width: 3840, height: 2160 }, focused: true, minimized: false };
  private async trip<T>(value: T): Promise<T> { this.calls++; await wait(HELPER_MS); return value; }
  async start() { return this.state; }
  async reset() { return this.trip(undefined); }
  async cursor() { return this.trip(this.position); }
  async glide(to: ComputerPoint, ms: number) { this.position = to; await wait(HELPER_MS + ms); this.calls++; }
  async button(_b: ComputerButton) { return this.trip(undefined); }
  async drag(_f: ComputerPoint, t: ComputerPoint) { this.position = t; return this.trip(undefined); }
  async wheel() { return this.trip(undefined); }
  async type() { return this.trip(undefined); }
  async keys() { return this.trip(undefined); }
  async releaseAll() { return undefined; }
  abort() { /* nothing in flight */ }
  async windows() { return this.trip([this.window]); }
  async windowAt() { return this.trip(this.window); }
  async foreground() { return this.trip(this.window); }
  async focus() { return true; }
  async launch(name: string) { return name; }
  async focusedPassword() { return this.trip(false); }
  async secureDesktop() { return this.trip(false); }
  async dispose() { /* nothing */ }
}

interface Row { scenario: string; before: Stat; after: Stat }
interface Stat { p50: number; p95: number; helperCalls: number }

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];

export async function measure(legacy: boolean, scenario: string, input: (i: number) => unknown, prep?: Partial<ComputerUseConfig>, runs = RUNS): Promise<Stat> {
  const display: ScreenDisplay = { id: "1", primary: true, name: "Display 1", input: { x: 0, y: 0, width: 3840, height: 2160 }, dip: { x: 0, y: 0, width: 3840, height: 2160 }, scaleFactor: 1, capture: { width: 3840, height: 2160 } };
  const driver = new CountingDriver();
  const host = createComputerHost({
    platform: "win32", driver, screen: syntheticScreen([display], legacy),
    clipboard: { read: () => "", write: () => undefined },
    audit: { append: () => undefined, list: async () => [], clear: async () => undefined },
    indicator: { show: () => undefined, update: () => undefined, flash: () => undefined, hide: () => undefined, dispose: () => undefined },
    killSwitch: new KillSwitch({ register: () => true, unregister: () => undefined }),
    selfPids: () => [], permissions: () => ({ screen: "n/a", accessibility: "n/a" }), pickFolder: async () => undefined, onState: () => undefined, smoke: true,
  });
  setComputerHost(host);
  resetComputerRuns();
  const settings: ComputerUseConfig = normalizeComputerUse({
    ...DEFAULT_COMPUTER_USE, enabled: true, approval: "auto", maxActionsPerRun: 0, maxActionsPerMinute: 0, ...prep,
    ...(legacy ? { stepDelayMs: 400, pointerMotion: "smooth", autoScreenshot: "always", settingsVersion: 2 } : {}),
  });
  const opts: ComputerRunOptions = { runKey: "bench", getSettings: () => settings, requestConsent: async () => "once", stopRun: () => undefined, vision: true };
  const ctx = { todos: [], computer: opts } as ToolContext;
  await runComputer({ action: "screenshot" }, undefined, ctx);
  const samples: number[] = [];
  let calls = 0;
  for (let i = 0; i < WARMUP + runs; i++) {
    const before = driver.calls;
    const t0 = performance.now();
    const result = await runComputer(input(i), undefined, ctx);
    const ms = performance.now() - t0;
    if (/^error/.test(result.output)) throw new Error(`${scenario}: ${result.output.slice(0, 160)}`);
    if (i >= WARMUP) { samples.push(ms); calls += driver.calls - before; }
  }
  await host.dispose();
  samples.sort((a, b) => a - b);
  return { p50: Math.round(percentile(samples, 0.5)), p95: Math.round(percentile(samples, 0.95)), helperCalls: Math.round(calls / runs * 10) / 10 };
}

export async function runBench(): Promise<Row[]> {
  const scenarios: Array<[string, (i: number) => unknown, Partial<ComputerUseConfig>?]> = [
    ["screenshot", () => ({ action: "screenshot" })],
    ["zoom", () => ({ action: "zoom", region: [0, 0, 640, 360] })],
    ["left_click (screenshot only if changed)", i => ({ action: "left_click", coordinate: [100 + (i % 50), 100] })],
    ["left_click (no screenshot)", i => ({ action: "left_click", coordinate: [100 + (i % 50), 100] }), { autoScreenshot: "off" }],
    ["type 20 chars", () => ({ action: "type", text: "hello world, 20 char" })],
    ["key", () => ({ action: "key", text: "enter" })],
    ["blind left_click (no prior screenshot)", i => ({ action: "left_click", coordinate: [100 + (i % 50), 100] })],
    ["batch: click + type + key + key", i => ({ action: "batch", actions: [{ action: "left_click", coordinate: [100 + (i % 50), 100] }, { action: "type", text: "ab" }, { action: "key", text: "a" }, { action: "key", text: "b" }] })],
  ];
  const rows: Row[] = [];
  for (const [scenario, input, prep] of scenarios) {
    // The before column cannot batch: the same four steps are four separate tool calls.
    const before = scenario.startsWith("batch")
      ? await measureSequence(true, input, prep)
      : await measure(true, scenario, input, prep);
    const after = await measure(false, scenario, input, prep);
    rows.push({ scenario, before, after });
  }
  return rows;
}

/** Four single calls (what a model without batching needs), summed per round. */
export async function measureSequence(legacy: boolean, input: (i: number) => unknown, prep?: Partial<ComputerUseConfig>, runs = RUNS): Promise<Stat> {
  const steps = (input(0) as { actions: unknown[] }).actions;
  const parts: Stat[] = [];
  for (let k = 0; k < steps.length; k++) parts.push(await measure(legacy, `step ${k + 1}`, i => (input(i) as { actions: unknown[] }).actions[k], prep, runs));
  return { p50: parts.reduce((n, p) => n + p.p50, 0), p95: parts.reduce((n, p) => n + p.p95, 0), helperCalls: Math.round(parts.reduce((n, p) => n + p.helperCalls, 0) * 10) / 10 };
}

export function formatRows(rows: Row[]): string {
  const pad = (s: string | number, n: number) => String(s).padEnd(n);
  const lines = [
    `Per tool call, ms (loopback: helper round trip ${HELPER_MS} ms, grab ${GRAB_MS_PER_MP} ms/MP, encode ${ENCODE_MS_PER_MP} ms/MP, 3840x2160 display, ${RUNS} runs after ${WARMUP} warm-ups)`,
    `${pad("scenario", 42)}${pad("before p50", 12)}${pad("before p95", 12)}${pad("after p50", 11)}${pad("after p95", 11)}${pad("helper calls b/a", 18)}`,
  ];
  for (const r of rows) lines.push(`${pad(r.scenario, 42)}${pad(r.before.p50, 12)}${pad(r.before.p95, 12)}${pad(r.after.p50, 11)}${pad(r.after.p95, 11)}${pad(`${r.before.helperCalls} / ${r.after.helperCalls}`, 18)}`);
  return lines.join("\n");
}

if (require.main === module) {
  runBench().then(rows => { console.log(formatRows(rows)); console.log("\nJSON " + JSON.stringify(rows)); }).catch(error => { console.error(error); process.exitCode = 1; });
}
