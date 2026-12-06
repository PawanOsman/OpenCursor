/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Items 15-18 of the computer-use batch: unlimited limits, fast actions (no unconditional waits, auto-screenshot modes, wait until,
// batch), blind coordinates / regions without a prior screenshot, and the multi-display scope.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runComputer } from "./computer";
import type { ToolContext } from "./types";
import { setComputerHost } from "../computer/registry";
import { getComputerRun, resetComputerRuns } from "../computer/runState";
import { FakeComputerHost } from "../computer/fakeHost";
import { DEFAULT_COMPUTER_USE, type ComputerConsent, type ComputerRunOptions, type ComputerUseConfig } from "../computer/types";

vi.mock("vscode", () => ({ workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) } }));

let host: FakeComputerHost;
let settings: ComputerUseConfig;
let opts: ComputerRunOptions;

const base = (patch: Partial<ComputerUseConfig> = {}): ComputerUseConfig => ({ ...DEFAULT_COMPUTER_USE, enabled: true, approval: "auto", blockedApps: [...DEFAULT_COMPUTER_USE.blockedApps], ...patch });
const ctx = (): ToolContext => ({ todos: [], computer: opts }) as ToolContext;
const run = (input: unknown, signal?: AbortSignal) => runComputer(input, signal, ctx());

function setup(patch: Partial<ComputerUseConfig> = {}, hostOptions: ConstructorParameters<typeof FakeComputerHost>[0] = {}) {
  settings = base(patch);
  host = new FakeComputerHost(hostOptions);
  setComputerHost(host);
  opts = { runKey: "chat1", getSettings: () => settings, requestConsent: vi.fn(async () => "once" as ComputerConsent), stopRun: vi.fn() };
}

beforeEach(() => setup());
afterEach(() => { resetComputerRuns(); setComputerHost(undefined); vi.useRealTimers(); });

describe("item 17: actions without a prior screenshot", () => {
  it("screenshot{region} returns the region with a note instead of the old ordering error", async () => {
    const result = await run({ action: "screenshot", region: [100, 100, 400, 300] });
    expect(result.output).not.toMatch(/no screenshot yet/);
    expect(result.output).toMatch(/captured without a prior full screenshot/);
    expect(result.image).toBeDefined();
    expect(host.captures[0]).toMatchObject({ viewOnly: true });
    expect(host.captures[1]).toMatchObject({ region: [100, 100, 400, 300] });
  });
  it("zoom works blind, with an image and a note", async () => {
    const result = await run({ action: "zoom", region: [0, 0, 200, 100] });
    expect(result.output).toMatch(/captured without a prior full screenshot/);
    expect(result.image).toBeDefined();
  });
  it("a click without a screenshot is performed at the given display pixels, with a note", async () => {
    const result = await run({ action: "left_click", coordinate: [400, 300] });
    expect(result.output).toMatch(/no screenshot had been taken yet/);
    expect(host.inputs).toHaveLength(1);
    expect(host.inputs[0]).toMatchObject({ kind: "click", at: { x: 400, y: 300 }, viewId: "v1" });
    expect(result.image).toBeDefined();
  });
  it("coordinates beyond the image but inside the physical screen are taken as physical pixels", async () => {
    const result = await run({ action: "left_click", coordinate: [1800, 1000] });
    expect(result.output).toMatch(/treated as physical screen pixels/);
    expect(host.inputs[0]).toMatchObject({ at: { x: 1200, y: 667 } });
  });
  it("out-of-range coordinates are clamped and say so", async () => {
    const result = await run({ action: "left_click", coordinate: [99999, 5] });
    expect(result.output).toMatch(/clamped to the screen/);
    expect(host.inputs[0]).toMatchObject({ at: { x: 1279, y: 5 } });
  });
  it("lenient regions: reversed, tiny and out-of-range regions still run", async () => {
    await run({ action: "screenshot" });
    const reversed = await run({ action: "zoom", region: [300, 300, 100, 100] });
    expect(reversed.output).not.toMatch(/^error:/);
    expect(reversed.output).toMatch(/swapped/);
    const tiny = await run({ action: "zoom", region: [10, 10, 12, 12] });
    expect(tiny.output).toMatch(/enlarged/);
    const outside = await run({ action: "zoom", region: [0, 0, 9999, 5000] });
    expect(outside.output).toMatch(/clamped/);
    expect(outside.image).toBeDefined();
  });
  it("is strict again once the model has seen a screenshot", async () => {
    await run({ action: "screenshot" });
    const result = await run({ action: "left_click", coordinate: [5000, 5] });
    expect(result.output).toMatch(/^error: .*outside the screenshot/);
  });
  it("a blind click on a protected app is still denied by the policy", async () => {
    setup({}, { target: { app: "1password.exe", title: "Vault", pid: 3, windowId: "0x30" } });
    const result = await run({ action: "left_click", coordinate: [10, 10] });
    expect(result.output).toMatch(/not allowed/);
    expect(host.inputs).toHaveLength(0);
  });
  it("cursor_position, drag, scroll and mouse down/up work blind too", async () => {
    expect((await run({ action: "cursor_position" })).output).toMatch(/Cursor at/);
    resetComputerRuns();
    expect((await run({ action: "left_click_drag", start_coordinate: [10, 10], coordinate: [200, 200] })).output).not.toMatch(/^error:/);
    resetComputerRuns();
    expect((await run({ action: "scroll", coordinate: [100, 100], scroll_direction: "down" })).output).not.toMatch(/^error:/);
    resetComputerRuns();
    expect((await run({ action: "left_mouse_down", coordinate: [100, 100] })).output).not.toMatch(/^error:/);
  });
});

describe("item 16: fast actions", () => {
  it("does not sleep after an input action when the pause is 0", async () => {
    vi.useFakeTimers();
    settings = base({ stepDelayMs: 0 });
    await run({ action: "screenshot" });
    const pending = run({ action: "key", text: "enter" });
    await vi.advanceTimersByTimeAsync(0);
    const result = await pending;
    expect(result.output).toMatch(/Pressed/);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("settle_ms pauses before the automatic screenshot", async () => {
    vi.useFakeTimers();
    await run({ action: "screenshot" });
    host.signature = "sig-2";
    let done = false;
    const pending = run({ action: "key", text: "enter", settle_ms: 300 }).then(r => { done = true; return r; });
    await vi.advanceTimersByTimeAsync(250);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect((await pending).image).toBeDefined();
  });
  it("autoScreenshot on-change: an unchanged screen returns text only, a changed one returns the image", async () => {
    settings = base({ autoScreenshot: "on-change" });
    await run({ action: "screenshot" });
    const same = await run({ action: "key", text: "enter" });
    expect(same.image).toBeUndefined();
    expect(same.output).toMatch(/Screen unchanged/);
    host.signature = "sig-2";
    const changed = await run({ action: "key", text: "enter" });
    expect(changed.image).toBeDefined();
    expect(changed.output).not.toMatch(/Screen unchanged/);
  });
  it("autoScreenshot off never captures; always captures every time", async () => {
    settings = base({ autoScreenshot: "off" });
    await run({ action: "screenshot" });
    const before = host.captures.length;
    expect((await run({ action: "key", text: "enter" })).image).toBeUndefined();
    expect(host.captures).toHaveLength(before);
    settings = base({ autoScreenshot: "always" });
    expect((await run({ action: "key", text: "enter" })).image).toBeDefined();
    expect((await run({ action: "key", text: "enter" })).image).toBeDefined();
  });
  it("wait with until=change returns as soon as the signature differs", async () => {
    await run({ action: "screenshot" });
    setTimeout(() => { host.signature = "sig-2"; }, 40);
    const result = await run({ action: "wait", until: "change", timeout_ms: 2000 });
    expect(result.output).toMatch(/Screen changed after \d+ ms/);
  });
  it("wait with until=stable returns once the screen stops changing, and times out otherwise", async () => {
    await run({ action: "screenshot" });
    const stable = await run({ action: "wait", until: "stable", timeout_ms: 2000 });
    expect(stable.output).toMatch(/Screen stable after/);
    let n = 0;
    const timer = setInterval(() => { host.signature = `sig-${++n + 10}`; }, 20);
    const busy = await run({ action: "wait", until: "stable", timeout_ms: 300 });
    clearInterval(timer);
    expect(busy.output).toMatch(/still changing/);
  });
  it("duration_ms is accepted for wait", async () => {
    const result = await run({ action: "wait", duration_ms: 20 });
    expect(result.output).toMatch(/Waited 0.02s/);
  });
});

describe("item 16: batch", () => {
  beforeEach(() => { settings = base({ autoScreenshot: "always" }); });
  it("runs the steps in order and returns one image", async () => {
    await run({ action: "screenshot" });
    const result = await run({ action: "batch", actions: [
      { action: "left_click", coordinate: [400, 300] }, { action: "type", text: "hello" }, { action: "key", text: "Return" }, { action: "wait", until: "stable" },
    ] });
    expect(host.inputs.map(i => i.kind)).toEqual(["click", "type", "key"]);
    expect(result.image).toBeDefined();
    expect(result.output.split("\n").filter(l => /^\d\. /.test(l))).toHaveLength(4);
    // only the last step takes the automatic screenshot
    expect(host.captures.filter(c => c.purpose === "view" && !c.viewOnly)).toHaveLength(2);
  });
  it("stops at the first failing step and says which steps were not run", async () => {
    await run({ action: "screenshot" });
    const result = await run({ action: "batch", actions: [
      { action: "type", text: "a" }, { action: "left_click", coordinate: [99999, 1] }, { action: "type", text: "b" }, { action: "key", text: "a" },
    ] });
    expect(host.inputs.map(i => i.kind)).toEqual(["type"]);
    expect(result.output).toMatch(/Stopped at step 2 \(left_click\)/);
    expect(result.output).toMatch(/steps 3-4 were not run/);
    expect(result.outcome?.status).toBe("failed");
  });
  it("continue_on_error keeps going", async () => {
    await run({ action: "screenshot" });
    const result = await run({ action: "batch", continue_on_error: true, actions: [
      { action: "left_click", coordinate: [99999, 1] }, { action: "type", text: "b" },
    ] });
    expect(host.inputs.map(i => i.kind)).toEqual(["type"]);
    expect(result.output).toMatch(/FAILED/);
  });
  it("counts every step toward the action limit and audits each step", async () => {
    settings = base({ maxActionsPerRun: 3 });
    await run({ action: "screenshot" });
    const result = await run({ action: "batch", actions: [{ action: "key", text: "a" }, { action: "key", text: "b" }, { action: "key", text: "c" }] });
    expect(host.inputs).toHaveLength(2);
    expect(result.output).toMatch(/action limit reached/);
    expect(host.auditLog.some(e => e.summary.startsWith("[batch 1/3]"))).toBe(true);
  });
  it("rejects nested batches, empty batches and batches over the size limit", async () => {
    expect((await run({ action: "batch", actions: [{ action: "batch", actions: [] }] })).output).toMatch(/cannot be nested/);
    expect((await run({ action: "batch", actions: [] })).output).toMatch(/non-empty array/);
    settings = base({ maxBatchActions: 2 });
    expect((await run({ action: "batch", actions: [{ action: "wait" }, { action: "wait" }, { action: "wait" }] })).output).toMatch(/at most 2/);
  });
  it("an unlimited batch size allows long batches", async () => {
    settings = base({ maxBatchActions: 0, maxActionsPerRun: 0, maxActionsPerMinute: 0 });
    await run({ action: "screenshot" });
    const steps = Array.from({ length: 60 }, () => ({ action: "key", text: "a" }));
    const result = await run({ action: "batch", actions: steps });
    expect(result.output).not.toMatch(/error/);
    expect(host.inputs).toHaveLength(60);
  });
  it("aborting mid-batch stops the remaining steps", async () => {
    await run({ action: "screenshot" });
    const ac = new AbortController();
    host.blockInput = true;
    const pending = run({ action: "batch", actions: [{ action: "key", text: "a" }, { action: "key", text: "b" }] }, ac.signal);
    await new Promise(resolve => setTimeout(resolve, 20));
    ac.abort();
    const result = await pending;
    expect(result.output).toMatch(/stopped by the user/i);
    expect(host.inputs).toHaveLength(0);
  });
  it("a batch whose later step is denied by policy stops there", async () => {
    settings = base({ permissions: { ...DEFAULT_COMPUTER_USE.permissions, key: "deny" } });
    await run({ action: "screenshot" });
    const result = await run({ action: "batch", actions: [{ action: "type", text: "a" }, { action: "key", text: "b" }] });
    expect(result.output).toMatch(/Stopped at step 2 \(key\)/);
  });
});

describe("item 15: unlimited limits", () => {
  it("unlimited actions per run and per minute never trigger the limit", async () => {
    settings = base({ maxActionsPerRun: 0, maxActionsPerMinute: 0, autoScreenshot: "off" });
    await run({ action: "screenshot" });
    for (let i = 0; i < 150; i++) expect((await run({ action: "key", text: "a" })).output).not.toMatch(/limit/);
    expect(getComputerRun("chat1").actions).toBeGreaterThan(150);
  });
  it("unlimited type, scroll, wait and hold are capped only by the internal ceilings", async () => {
    settings = base({ maxTypeChars: 0, maxScrollTicks: 0, maxWaitSeconds: 0, maxHoldSeconds: 0, autoScreenshot: "off" });
    await run({ action: "screenshot" });
    const long = "x".repeat(20_000);
    expect((await run({ action: "type", text: long })).output).not.toMatch(/^error:/);
    expect((host.inputs.at(-1) as any).text).toHaveLength(20_000);
    await run({ action: "scroll", scroll_direction: "down", scroll_amount: 400 });
    expect((host.inputs.at(-1) as any).dy).toBe(400);
  });
  it("finite limits still report their cap", async () => {
    settings = base({ maxTypeChars: 10 });
    expect((await run({ action: "type", text: "x".repeat(11) })).output).toMatch(/limited to 10/);
  });
});

describe("item 18: display scope", () => {
  it("list_displays shows only the shared displays and says how many are hidden", async () => {
    setup({ displayScope: "primary" }, { extraDisplays: [{ id: "2002" }] });
    const result = await run({ action: "list_displays" });
    expect(result.output).toContain("1. id 1001 (primary)");
    expect(result.output).not.toContain("2002");
    expect(result.output).toMatch(/1 other display\(s\) are not shared/);
    setup({ displayScope: "all" }, { extraDisplays: [{ id: "2002" }] });
    expect((await run({ action: "list_displays" })).output).toContain("2002");
  });
  it("screenshot{display} outside the shared set is refused", async () => {
    setup({ displayScope: "primary" }, { extraDisplays: [{ id: "2002" }] });
    expect((await run({ action: "screenshot", display: "2" })).output).toMatch(/not shared with the agent/);
    setup({ displayScope: "custom", displays: ["2002"] }, { extraDisplays: [{ id: "2002" }] });
    expect((await run({ action: "screenshot", display: "2" })).output).not.toMatch(/^error:/);
    expect((await run({ action: "screenshot", display: "1" })).output).toMatch(/not shared/);
  });
  it("scope all produces one multi-display view with a layout map", async () => {
    setup({ displayScope: "all" }, { extraDisplays: [{ id: "2002", width: 1280, height: 720 }] });
    const result = await run({ action: "screenshot" });
    expect(result.output).toMatch(/Displays in this image \(black = not shared\): 1 "Display 1" primary/);
    const view = getComputerRun("chat1").view!;
    expect(view.physical).toEqual({ width: 3200, height: 1080 });
    expect(view.regions).toHaveLength(2);
  });
});
