/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computerTool, planAction, resolveWindow, runComputer, validAppName } from "./computer";
import type { ToolContext } from "./types";
import { setComputerHost } from "../computer/registry";
import { endComputerRun, getComputerRun, resetComputerRuns } from "../computer/runState";
import { FakeComputerHost, NOTEPAD } from "../computer/fakeHost";
import { withExecutionProfile } from "../execution";
import { COMPUTER_LIMITS, ComputerError, DEFAULT_COMPUTER_USE, type ComputerConsent, type ComputerConsentRequest, type ComputerRunOptions, type ComputerUseConfig } from "../computer/types";

vi.mock("vscode", () => ({ workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) } }));

let host: FakeComputerHost;
let settings: ComputerUseConfig;
let consent: ReturnType<typeof vi.fn<(request: ComputerConsentRequest, signal: AbortSignal) => Promise<ComputerConsent>>>;
let stopRun: ReturnType<typeof vi.fn<(reason: string) => void>>;
let opts: ComputerRunOptions;

const base = (patch: Partial<ComputerUseConfig> = {}): ComputerUseConfig => ({ ...DEFAULT_COMPUTER_USE, enabled: true, approval: "auto", stepDelayMs: 0, autoScreenshot: "always", blockedApps: [...DEFAULT_COMPUTER_USE.blockedApps], ...patch });
const ctx = (): ToolContext => ({ todos: [], computer: opts }) as ToolContext;
const run = (input: unknown, signal?: AbortSignal) => runComputer(input, signal, ctx());

function setup(patch: Partial<ComputerUseConfig> = {}, hostOptions: ConstructorParameters<typeof FakeComputerHost>[0] = {}, vision?: boolean) {
  settings = base(patch);
  host = new FakeComputerHost(hostOptions);
  setComputerHost(host);
  consent = vi.fn(async () => "once" as ComputerConsent);
  stopRun = vi.fn<(reason: string) => void>();
  opts = { runKey: "chat1", getSettings: () => settings, requestConsent: consent, stopRun, vision };
}

beforeEach(() => setup());
afterEach(() => { resetComputerRuns(); setComputerHost(undefined); });

describe("availability", () => {
  it("is unavailable without a registered host or run options", async () => {
    setComputerHost(undefined);
    expect((await run({ action: "screenshot" })).output).toMatch(/^error: Computer use is not available here/);
    setComputerHost(host);
    expect((await runComputer({ action: "screenshot" }, undefined, { todos: [] } as ToolContext)).output).toMatch(/not available here/);
  });
  it("refuses while the master switch is off", async () => {
    settings = base({ enabled: false });
    expect((await run({ action: "screenshot" })).output).toMatch(/turned off in Settings > Computer use/);
    expect(host.calls).toEqual([]);
  });
  it("refuses in container execution mode", async () => {
    const result = await withExecutionProfile({ kind: "container", image: "node:22" }, "/workspace", () => run({ action: "screenshot" }));
    expect(result.output).toBe("error: Computer use is not available in container execution mode");
    expect(host.calls).toEqual([]);
  });
  it("refuses when the host reports unavailable, but allows observing while OpenCursor is elevated", async () => {
    host.statusValue = { ...host.statusValue, available: false, reason: "no driver" };
    expect((await run({ action: "screenshot" })).output).toMatch(/error: not allowed: .*not available/);
    resetComputerRuns();
    // SPEC8b §4: elevated no longer refuses computer use; a screenshot goes through (only driving elevated windows is blocked).
    host.statusValue = { ...host.statusValue, available: true, elevated: true };
    expect((await run({ action: "screenshot" })).output).not.toMatch(/^error:/);
    expect(host.captures.length).toBeGreaterThan(0);
  });
  it("is a mutating tool named Computer with a single action schema", () => {
    expect(computerTool.mutating).toBe(true);
    expect(computerTool.schema.function.name).toBe("Computer");
    const params = computerTool.schema.function.parameters as any;
    expect(params.required).toEqual(["action"]);
    expect(params.properties.action.enum).toHaveLength(25);
    expect(params.properties.action.enum).toContain("batch");
    expect(JSON.stringify(params).length).toBeLessThan(5000);
  });
});

describe("screenshots and the model's coordinate space", () => {
  it("returns one image, a transcript thumbnail and a text description with the scale", async () => {
    const result = await run({ action: "screenshot" });
    expect(result.output).toContain("Screen: display 1001 1920x1080 shown as 1280x720 (x1.5).");
    expect(result.output).toContain("Cursor (5, 6).");
    expect(result.output).toContain("Active window: \"Untitled - Notepad\" (notepad.exe).");
    expect(result.output).toContain("[0x10] Untitled - Notepad (notepad.exe) 100,100,800,600 focused");
    expect(result.image).toEqual({ mime: "image/jpeg", base64: "QUJD" });
    expect(result.shots).toEqual([{ dataUrl: "data:image/jpeg;base64,dA==", width: 8, height: 4, label: "Screenshot" }]);
    expect(host.captures[0]).toMatchObject({ purpose: "view", maxEdge: 1280, quality: 70, thumbnail: true });
    expect(host.captures[0].mask).toEqual(expect.arrayContaining(["1password", "consent.exe"]));
  });
  it("passes the configured size, quality and display", async () => {
    settings = base({ maxEdge: 800, quality: 55, displayScope: "custom", displays: ["1001"] });
    await run({ action: "screenshot" });
    expect(host.captures[0]).toMatchObject({ maxEdge: 800, quality: 55, scope: { scope: "custom", displays: ["1001"] } });
  });
  it("resolves display ids and 1-based indexes and rejects unknown ones", async () => {
    await run({ action: "screenshot", display: "1" });
    expect(host.captures[0].display).toBe("1001");
    await run({ action: "screenshot", display: "1001" });
    expect(host.captures[1].display).toBe("1001");
    expect((await run({ action: "screenshot", display: "9" })).output).toMatch(/display "9" not found/);
  });
  it("hides protected windows from the text list", async () => {
    host.windowList = [
      ...host.windowList,
      { id: "0x20", pid: 2, app: "1Password.exe", title: "Vault", bounds: { x: 0, y: 0, width: 10, height: 10 }, focused: false, minimized: false },
    ];
    const result = await run({ action: "screenshot" });
    expect(result.output).not.toContain("Vault");
    expect((await run({ action: "list_windows" })).output).not.toContain("1Password");
  });
  it("zoom never changes the active view; a region screenshot creates a new one", async () => {
    await run({ action: "screenshot" });
    const first = getComputerRun("chat1").view!;
    const zoom = await run({ action: "zoom", region: [100, 100, 300, 200] });
    expect(host.captures[1]).toMatchObject({ purpose: "zoom", region: [100, 100, 300, 200], viewId: first.viewId });
    expect(getComputerRun("chat1").view).toBe(first);
    expect(zoom.output).toContain("Zoomed image");
    expect(zoom.image).toBeDefined();
    await run({ action: "screenshot", region: [0, 0, 640, 360] });
    const region = getComputerRun("chat1").view!;
    expect(region.viewId).not.toBe(first.viewId);
    expect(region.physical).toEqual({ width: 960, height: 540 });
    expect(region.origin).toEqual({ x: 0, y: 0 });
  });
  it("keeps the region coordinate space for the screenshot attached to an input action", async () => {
    await run({ action: "screenshot" });
    await run({ action: "screenshot", region: [320, 180, 960, 540] });
    const regionView = getComputerRun("chat1").view!;
    expect(regionView.origin).toEqual({ x: 480, y: 270 });
    const click = await run({ action: "left_click", coordinate: [10, 10] });
    expect(click.output).toMatch(/^Clicked \(10, 10\)/);
    const follow = host.captures.at(-1)!;
    expect(follow).toMatchObject({ purpose: "view", region: [0, 0, regionView.image.width, regionView.image.height], viewId: regionView.viewId });
  });
  it("screenshots a window by id and refuses protected windows", async () => {
    await run({ action: "screenshot", window: "0x10" });
    expect(host.captures[0].window).toBe("0x10");
    host.windowList = [{ id: "0x99", pid: 3, app: "bitwarden.exe", title: "Bitwarden", bounds: { x: 0, y: 0, width: 10, height: 10 }, focused: false, minimized: false }];
    expect((await run({ action: "screenshot", window: "0x99" })).output).toMatch(/not allowed: .*protected/);
    // An unknown window is not fatal for a screenshot: the screen is shown with a note.
    expect((await run({ action: "screenshot", window: "0x77" })).output).toMatch(/window "0x77" was not found, so this is a screenshot of the screen/);
  });
  it("withholds the image for text-only models but keeps the description and the transcript thumbnail", async () => {
    setup({}, {}, false);
    const result = await run({ action: "screenshot" });
    expect(result.image).toBeUndefined();
    expect(result.output).toContain("screenshot withheld: this model cannot read images");
    expect(result.output).toContain("Windows:");
    expect(result.shots).toHaveLength(1);
  });
  it("drops an image above the size ceiling instead of sending it", async () => {
    const original = host.capture.bind(host);
    host.capture = async (request, signal) => ({ ...(await original(request, signal)), image: { mime: "image/jpeg", base64: "A".repeat(COMPUTER_LIMITS.imageBase64Bytes + 1), width: 1, height: 1 } });
    const result = await run({ action: "screenshot" });
    expect(result.image).toBeUndefined();
    expect(result.output).toContain("screenshot omitted");
  });
  it("reports capture failures without crashing", async () => {
    host.failCapture = new ComputerError("PERMISSION", "error: Screen Recording permission is required");
    const result = await run({ action: "screenshot" });
    expect(result.output).toBe("error: Screen Recording permission is required");
    expect(host.auditLog.at(-1)).toMatchObject({ result: "error" });
  });
  it("saves screenshots only when asked to", async () => {
    await run({ action: "screenshot" });
    expect(host.saved).toEqual([]);
    settings = base({ saveScreenshots: true, screenshotFolder: "C:/shots" });
    await run({ action: "screenshot" });
    expect(host.saved).toEqual(["Screenshot"]);
  });
});

describe("input actions", () => {
  beforeEach(async () => { await run({ action: "screenshot" }); host.calls = []; });

  it.each([
    [{ action: "mouse_move", coordinate: [100, 50] }, { kind: "move", to: { x: 100, y: 50 } }],
    [{ action: "left_click", coordinate: [412, 300] }, { kind: "click", at: { x: 412, y: 300 }, button: "left", count: 1, modifiers: [] }],
    [{ action: "left_click", coordinate: [4, 3], text: "shift" }, { kind: "click", button: "left", count: 1, modifiers: ["shift"] }],
    [{ action: "right_click", coordinate: [1, 2] }, { kind: "click", button: "right", count: 1 }],
    [{ action: "middle_click", coordinate: [1, 2] }, { kind: "click", button: "middle", count: 1 }],
    [{ action: "double_click", coordinate: [1, 2] }, { kind: "click", button: "left", count: 2 }],
    [{ action: "triple_click", coordinate: [1, 2] }, { kind: "click", button: "left", count: 3 }],
    [{ action: "left_mouse_down" }, { kind: "down", button: "left", at: undefined }],
    [{ action: "left_mouse_down", coordinate: [9, 9] }, { kind: "down", at: { x: 9, y: 9 } }],
    [{ action: "left_mouse_up", coordinate: [9, 9] }, { kind: "up", at: { x: 9, y: 9 } }],
    [{ action: "left_click_drag", start_coordinate: [10, 10], coordinate: [200, 100] }, { kind: "drag", from: { x: 10, y: 10 }, to: { x: 200, y: 100 }, button: "left" }],
    [{ action: "scroll", coordinate: [5, 5], scroll_direction: "down", scroll_amount: 4 }, { kind: "scroll", at: { x: 5, y: 5 }, dx: 0, dy: 4 }],
    [{ action: "scroll", scroll_direction: "up" }, { kind: "scroll", dx: 0, dy: -3 }],
    [{ action: "scroll", scroll_direction: "left", scroll_amount: 2 }, { kind: "scroll", dx: -2, dy: 0 }],
    [{ action: "scroll", scroll_direction: "right", scroll_amount: 999 }, { kind: "scroll", dx: 50, dy: 0 }],
    [{ action: "type", text: "héllo\nworld" }, { kind: "type", text: "héllo\nworld" }],
    [{ action: "key", text: "Control+S" }, { kind: "key", keys: ["ctrl", "s"] }],
    [{ action: "hold_key", text: "shift", duration: 2 }, { kind: "hold", keys: ["shift"], durationMs: 2000 }],
    [{ action: "hold_key", text: "a" }, { kind: "hold", keys: ["a"], durationMs: 1000 }],
  ])("%j", async (input, expected) => {
    const viewBefore = getComputerRun("chat1").view!.viewId;
    const result = await run(input);
    expect(result.output.startsWith("error:"), result.output).toBe(false);
    expect(host.inputs.at(-1)).toMatchObject(expected as object);
    const op = host.inputs.at(-1) as { viewId?: string };
    if ("coordinate" in (input as object) || "start_coordinate" in (input as object)) expect(op.viewId).toBe(viewBefore);
  });

  it("describes the action and the window it landed in, then attaches a fresh screenshot", async () => {
    const result = await run({ action: "left_click", coordinate: [412, 300] });
    expect(result.output).toContain("Clicked (412, 300) in \"Untitled - Notepad\" (notepad.exe).");
    expect(result.output).toContain("Screen: display");
    expect(result.image).toBeDefined();
    expect(result.shots?.[0].label).toBe("Clicked (412, 300)");
    expect(host.captures.at(-1)).toMatchObject({ purpose: "view" });
  });
  it("never puts typed text in the label", async () => {
    const result = await run({ action: "type", text: "secret-ish" });
    expect(result.shots?.[0].label).toBe("Typed 10 characters");
  });
  it("skips the follow-up screenshot when disabled", async () => {
    settings = base({ autoScreenshot: "off" });
    const before = host.captures.length;
    const result = await run({ action: "key", text: "enter" });
    expect(result.image).toBeUndefined();
    expect(result.shots).toBeUndefined();
    expect(host.captures).toHaveLength(before);
  });
  it("survives a failed follow-up screenshot", async () => {
    host.failCapture = new ComputerError("TIMEOUT", "capture");
    const result = await run({ action: "key", text: "enter" });
    expect(result.output).toContain("Pressed enter");
    expect(result.output).toContain("(screenshot failed:");
    expect(result.output.startsWith("error:")).toBe(false);
  });
  it("pauses after input actions by stepDelayMs", async () => {
    settings = base({ stepDelayMs: 60 });
    const start = Date.now();
    await run({ action: "key", text: "enter" });
    expect(Date.now() - start).toBeGreaterThanOrEqual(50);
  });
  it("wait sleeps then returns a screenshot", async () => {
    const start = Date.now();
    const result = await run({ action: "wait", duration: 0.2 });
    expect(Date.now() - start).toBeGreaterThanOrEqual(150);
    expect(result.output).toContain("Waited 0.2s");
    expect(result.image).toBeDefined();
    expect(host.inputs).toHaveLength(0);
  });
  it("cursor_position, list_displays and list_windows are text only", async () => {
    expect((await run({ action: "cursor_position" })).output).toBe("Cursor at (5, 6) in the latest screenshot.");
    const displays = await run({ action: "list_displays" });
    expect(displays.output).toContain("1. id 1001 (primary) Display 1 1920x1080");
    expect(displays.image).toBeUndefined();
    const windows = await run({ action: "list_windows" });
    expect(windows.output).toBe("[0x10] Untitled - Notepad (notepad.exe) 100,100,800,600 focused");
  });
});

describe("DPI scaling", () => {
  it("passes screenshot-pixel coordinates untouched and describes a 150% layout", async () => {
    setup({}, { physical: { width: 1920, height: 1080 }, scale: 1.5 });
    settings = base({ maxEdge: 960 });
    const shot = await run({ action: "screenshot" });
    expect(shot.output).toContain("1920x1080 shown as 960x540 (x2)");
    await run({ action: "left_click", coordinate: [480, 270] });
    expect(host.inputs[0]).toMatchObject({ kind: "click", at: { x: 480, y: 270 } });
    const rejected = await run({ action: "left_click", coordinate: [960, 270] });
    expect(rejected.output).toMatch(/outside the screenshot \(960x540\)/);
    expect(host.inputs).toHaveLength(1);
  });
  it("small displays are not upscaled", async () => {
    setup({}, { physical: { width: 800, height: 600 } });
    const shot = await run({ action: "screenshot" });
    expect(shot.output).toContain("display 1001 800x600.");
    expect(shot.output).not.toContain("shown as");
  });
});

describe("validation", () => {
  const err = async (input: unknown, pattern: RegExp) => {
    const result = await run(input);
    expect(result.output).toMatch(/^error:/);
    expect(result.output).toMatch(pattern);
    expect(host.inputs).toHaveLength(0);
  };
  it("works without a prior screenshot (blind coordinates) instead of failing for ordering", async () => {
    const click = await run({ action: "left_click", coordinate: [1, 1] });
    expect(click.output).not.toMatch(/^error:/);
    expect(click.output).toMatch(/no screenshot had been taken yet/);
    expect(host.inputs).toHaveLength(1);
  });
  describe("after a screenshot", () => {
    beforeEach(async () => { await run({ action: "screenshot" }); });
    it("checks required arguments per action", async () => {
      await err({ action: "left_click" }, /coordinate is required for left_click/);
      await err({ action: "mouse_move" }, /coordinate is required/);
      await err({ action: "left_click_drag", coordinate: [1, 1] }, /start_coordinate is required/);
      await err({ action: "left_click_drag", start_coordinate: [1, 1] }, /coordinate is required/);
      await err({ action: "type" }, /text is required for type/);
      await err({ action: "type", text: "" }, /text is required for type/);
      await err({ action: "key" }, /text .* is required/);
      await err({ action: "zoom" }, /region .* is required for zoom/);
      await err({ action: "focus_window" }, /window .* is required/);
      await err({ action: "open_application" }, /app .* is required/);
      await err({ action: "write_clipboard" }, /text is required for write_clipboard/);
    });
    it("rejects malformed values", async () => {
      await err({ action: "left_click", coordinate: ["1", "2"] }, /numbers/);
      await err({ action: "left_click", coordinate: [1] }, /\[x, y\]/);
      await err({ action: "left_click", coordinate: [-1, 5] }, /outside the screenshot/);
      await err({ action: "left_click", coordinate: [1280, 5] }, /outside the screenshot/);
      await err({ action: "left_click_drag", start_coordinate: [5000, 1], coordinate: [1, 1] }, /start_coordinate .* outside/);
      await err({ action: "left_click", coordinate: [1, 1], text: "ctrl+a" }, /only ctrl, shift and alt/);
      await err({ action: "scroll", scroll_direction: "sideways" }, /scroll_direction/);
      await err({ action: "scroll", scroll_amount: "many" }, /scroll_amount/);
      await err({ action: "type", text: "a\u0007b" }, /control characters/);
      await err({ action: "type", text: "x".repeat(COMPUTER_LIMITS.typeChars + 1) }, /longer than/);
      await err({ action: "type", text: 5 }, /text must be a string/);
      await err({ action: "wait", duration: "soon" }, /duration must be a number/);
      await err({ action: "zoom", region: "all" }, /region must be/);
      // Conflicting screenshot arguments are repaired with a note, not rejected (see "screenshot argument repair").
      await err({ action: "nonsense" }, /unknown action "nonsense"/);
      await err({}, /unknown action/);
      await err(null, /unknown action/);
    });
    it("clamps durations and scroll amounts into their limits", async () => {
      const plan = (input: unknown) => planAction(input, settings, getComputerRun("chat1"));
      expect(plan({ action: "wait", duration: 9999 }).seconds).toBe(COMPUTER_LIMITS.waitSeconds[1]);
      expect(plan({ action: "wait", duration: 0.001 }).seconds).toBe(0.01);
      expect(plan({ action: "wait" }).seconds).toBe(1);
      expect(plan({ action: "hold_key", text: "a", duration: 99 }).seconds).toBe(COMPUTER_LIMITS.holdSeconds[1]);
      expect(plan({ action: "scroll", scroll_amount: 0 }).amount).toBe(1);
      expect(plan({ action: "scroll", scroll_amount: 2.6 }).amount).toBe(3);
    });
    it("refuses launcher, security and emergency key chords", async () => {
      await err({ action: "key", text: "win+r" }, /not allowed.*launcher/);
      await err({ action: "key", text: "cmd+space" }, /not allowed/);
      await err({ action: "key", text: "ctrl+alt+delete" }, /Ctrl\+Alt\+Delete/);
      await err({ action: "hold_key", text: "ctrl+alt+shift+backspace" }, /emergency stop/);
      await err({ action: "key", text: "f30" }, /unsupported key/);
    });
  });
});

describe("view invalidation", () => {
  it("reports a layout change and requires a new screenshot", async () => {
    await run({ action: "screenshot" });
    host.bumpEpoch();
    const stale = await run({ action: "left_click", coordinate: [5, 5] });
    expect(stale.output).toMatch(/^error: .*take a new screenshot/);
    expect(getComputerRun("chat1").view).toBeUndefined();
    // The stale view is dropped; the next coordinate action is blind (implicit view of the current layout) and says so.
    expect((await run({ action: "left_click", coordinate: [5, 5] })).output).toMatch(/no screenshot had been taken yet/);
    await run({ action: "screenshot" });
    expect((await run({ action: "left_click", coordinate: [5, 5] })).output).not.toMatch(/^error:/);
  });
});

describe("limits", () => {
  it("stops at the per-run action limit and says so", async () => {
    settings = base({ maxActionsPerRun: 3 });
    for (let i = 0; i < 3; i++) expect((await run({ action: "screenshot" })).output).not.toMatch(/^error:/);
    const blocked = await run({ action: "screenshot" });
    expect(blocked.output).toMatch(/^error: action limit reached \(3\/run\)/);
    expect(host.auditLog.at(-1)).toMatchObject({ result: "denied" });
  });
  it("applies the per-minute window and lets validation errors through without counting", async () => {
    settings = base({ maxActionsPerMinute: 2 });
    await run({ action: "left_click" });
    await run({ action: "screenshot" });
    await run({ action: "screenshot" });
    expect((await run({ action: "screenshot" })).output).toMatch(/^error: rate limit reached \(2\/minute\)/);
  });
  it("applies a limit lowered in settings to the run in progress", async () => {
    await run({ action: "screenshot" });
    await run({ action: "screenshot" });
    settings = base({ maxActionsPerRun: 2 });
    expect((await run({ action: "screenshot" })).output).toMatch(/action limit reached/);
  });
  it("counts again after the run ends", async () => {
    settings = base({ maxActionsPerRun: 1 });
    await run({ action: "screenshot" });
    expect((await run({ action: "screenshot" })).output).toMatch(/limit reached/);
    endComputerRun("chat1");
    host.stopped = false;
    expect((await run({ action: "screenshot" })).output).not.toMatch(/^error:/);
  });
});

describe("abort and emergency stop", () => {
  beforeEach(async () => { await run({ action: "screenshot" }); });
  it("aborting mid-action releases held input and reports a stop", async () => {
    host.blockInput = true;
    const ac = new AbortController();
    const pending = run({ action: "hold_key", text: "shift", duration: 5 }, ac.signal);
    await vi.waitFor(() => expect(host.held).toBe(1));
    ac.abort();
    const result = await pending;
    expect(result.output).toMatch(/^error: stopped by the user/);
    expect(host.held).toBe(0);
    expect(host.releaseCount).toBeGreaterThanOrEqual(1);
    expect(host.auditLog.at(-1)).toMatchObject({ result: "stopped" });
  });
  it("does not start when the signal is already aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    const before = host.calls.length;
    expect((await run({ action: "key", text: "enter" }, ac.signal)).output).toMatch(/cancelled/);
    expect(host.calls).toHaveLength(before);
  });
  it("an abort during the step delay stops before the follow-up screenshot", async () => {
    settings = base({ stepDelayMs: 2000 });
    const ac = new AbortController();
    const pending = run({ action: "key", text: "enter" }, ac.signal);
    await vi.waitFor(() => expect(host.inputs).toHaveLength(1));
    ac.abort();
    const result = await pending;
    expect(result.output).toMatch(/stopped/);
  });
  it("the emergency stop aborts the action in flight, cancels the run and blocks further actions", async () => {
    host.blockInput = true;
    const pending = run({ action: "left_click", coordinate: [3, 3] });
    await vi.waitFor(() => expect(host.held).toBe(1));
    await host.emergencyStop("shortcut");
    const result = await pending;
    expect(result.output).toMatch(/^error: stopped by the user/);
    expect(stopRun).toHaveBeenCalledWith("shortcut");
    expect(host.held).toBe(0);
    host.blockInput = false;
    const next = await run({ action: "key", text: "enter" });
    expect(next.output).toMatch(/^error: stopped by the user/);
    expect(host.inputs).toHaveLength(0);
  });
});

describe("safety policy through the tool", () => {
  beforeEach(async () => { await run({ action: "screenshot" }); host.calls = []; });
  it("never sends input to blocked, denied, terminal or OpenCursor windows", async () => {
    const attempt = async (target: typeof NOTEPAD, patch: Partial<ComputerUseConfig> = {}) => {
      host.target = target; host.fg = target; settings = base(patch);
      return run({ action: "left_click", coordinate: [5, 5] });
    };
    expect((await attempt({ app: "1Password.exe", title: "Vault", pid: 2 })).output).toMatch(/^error: not allowed: .*protected sensitive app/);
    expect((await attempt(NOTEPAD, { deniedApps: ["notepad"] })).output).toMatch(/denied apps list/);
    expect((await attempt({ app: "cmd.exe", title: "Command Prompt", pid: 3 })).output).toMatch(/terminal/);
    expect((await attempt({ app: "opencursor.exe", title: "OpenCursor", pid: 4, isSelf: true })).output).toMatch(/OpenCursor's own window/);
    expect((await attempt({ app: "installer.exe", title: "Setup", pid: 5, elevated: true })).output).toMatch(/administrator rights/);
    expect(host.inputs).toHaveLength(0);
    expect(host.auditLog.filter(e => e.result === "denied")).toHaveLength(5);
  });
  it("judges the keyboard against the foreground window", async () => {
    host.target = NOTEPAD;
    host.fg = { app: "WindowsTerminal.exe", title: "PowerShell", pid: 9 };
    expect((await run({ action: "type", text: "rm -rf /" })).output).toMatch(/terminal/);
    expect(host.inputs).toHaveLength(0);
  });
  it("judges a pointer action by the window under the point, not by the foreground window", async () => {
    // OpenCursor itself is usually the foreground window (the user just sent the task from it): clicking another app must work.
    host.fg = { app: "opencursor.exe", title: "OpenCursor", pid: 4, isSelf: true };
    host.target = NOTEPAD;
    expect((await run({ action: "left_click", coordinate: [5, 5] })).output).toMatch(/^Clicked/);
    expect(host.inputs).toHaveLength(1);
    // a password manager in the background does not matter either; the one under the pointer does
    host.fg = { app: "bitwarden.exe", title: "Bitwarden", pid: 9 };
    expect((await run({ action: "left_click", coordinate: [5, 5] })).output).toMatch(/^Clicked/);
    host.target = { app: "bitwarden.exe", title: "Bitwarden", pid: 9 };
    expect((await run({ action: "left_click", coordinate: [5, 5] })).output).toMatch(/protected sensitive app/);
    expect(host.inputs).toHaveLength(2);
  });
  it("refuses input when no window can be identified (no fail-open)", async () => {
    host.fg = undefined as never;
    const typed = await run({ action: "type", text: "hello" });
    expect(typed.output).toMatch(/^error: not allowed: could not identify the window/);
    host.target = undefined as never;
    expect((await run({ action: "left_click", coordinate: [5, 5] })).output).toMatch(/^error: not allowed: could not identify the window/);
    expect(host.inputs).toHaveLength(0);
  });
  it("refuses launcher chords that would start commands outside the Shell approval policy", async () => {
    for (const chord of ["ctrl+esc", "ctrl+shift+esc", "alt+f2", "alt+space", "ctrl+alt+t", "win+r"]) {
      expect((await run({ action: "key", text: chord })).output, chord).toMatch(/^error:/);
    }
    expect(host.inputs).toHaveLength(0);
  });
  it("judges the application that really opened, not only the typed name", async () => {
    settings = base({ permissions: { ...DEFAULT_COMPUTER_USE.permissions, focus_window: "allow", open_application: "allow" } });
    host.target = { app: "windowsterminal.exe", title: "Windows Terminal", pid: 7 };
    const result = await run({ action: "open_application", app: "term" });
    expect(result.output).toMatch(/will not be controlled: .*terminal/);
    expect(result.image).toBeUndefined();
  });
  it("judges again after a consent prompt: a window that changed during the wait is refused", async () => {
    settings = base({ approval: "new-apps" });
    host.target = NOTEPAD;
    consent.mockImplementation(async () => {
      host.target = { app: "1Password.exe", title: "Vault", pid: 2 };
      return "once";
    });
    const result = await run({ action: "left_click", coordinate: [5, 5] });
    expect(result.output).toMatch(/^error: not allowed: .*protected sensitive app/);
    expect(host.inputs).toHaveLength(0);
  });
  it("honours a feature switched off while waiting for consent", async () => {
    settings = base({ approval: "ask" });
    consent.mockImplementation(async () => { settings = base({ enabled: false }); return "once"; });
    const result = await run({ action: "screenshot" });
    expect(result.output).toMatch(/turned off/);
  });
  it("never logs typed text after the host refused a password-like field", async () => {
    settings = base({ logTypedText: true });
    host.failNextInput = new ComputerError("BLOCKED", "The focused field looks like a password field.");
    const result = await run({ action: "type", text: "hunter2-secret" });
    expect(result.output).toMatch(/password field/);
    const entry = host.auditLog[host.auditLog.length - 1];
    expect(entry.summary).toBe("Type [14 chars]");
    expect(JSON.stringify(entry)).not.toContain("hunter2");
  });
  it("refuses typing into a password-like field", async () => {
    host.fg = { ...NOTEPAD, passwordField: true };
    const result = await run({ action: "type", text: "hunter2" });
    expect(result.output).toMatch(/password field/);
    expect(host.inputs).toHaveLength(0);
    expect(JSON.stringify(host.auditLog)).not.toContain("hunter2");
  });
  it("restricts Alt+F4 to allowlisted apps", async () => {
    expect((await run({ action: "key", text: "alt+f4" })).output).toMatch(/Alt\+F4 is only allowed/);
    settings = base({ allowedApps: ["notepad"] });
    expect((await run({ action: "key", text: "alt+f4" })).output).not.toMatch(/^error:/);
  });
  it("auto mode with an allowlist refuses other apps", async () => {
    settings = base({ allowedApps: ["calc"] });
    expect((await run({ action: "left_click", coordinate: [5, 5] })).output).toMatch(/not in the allowed apps list/);
  });
  it("applies settings changes immediately to later actions", async () => {
    expect((await run({ action: "key", text: "enter" })).output).not.toMatch(/^error:/);
    settings = base({ deniedApps: ["notepad"] });
    expect((await run({ action: "key", text: "enter" })).output).toMatch(/denied apps list/);
  });
});

describe("consent", () => {
  it("ask mode raises one session consent for the chat, even for a screenshot", async () => {
    setup({ approval: "ask" });
    await run({ action: "screenshot" });
    await run({ action: "key", text: "enter" });
    await run({ action: "screenshot" });
    expect(consent).toHaveBeenCalledTimes(1);
    expect(consent.mock.calls[0][0]).toMatchObject({ kind: "session" });
    expect(host.auditLog[0].approval).toBe("consent");
  });
  it("a denied session consent runs nothing and reports it", async () => {
    setup({ approval: "ask" });
    consent.mockResolvedValue("deny");
    const result = await run({ action: "screenshot" });
    expect(result.output).toMatch(/^error: not allowed: the user did not allow screen access/);
    expect(host.captures).toHaveLength(0);
    expect(host.begun).toHaveLength(0);
    await run({ action: "screenshot" });
    expect(consent).toHaveBeenCalledTimes(2);
  });
  it("consent is remembered per chat, not across chats", async () => {
    setup({ approval: "ask" });
    await run({ action: "screenshot" });
    opts = { ...opts, runKey: "chat2" };
    await run({ action: "screenshot" });
    expect(consent).toHaveBeenCalledTimes(2);
  });
  it("new-apps mode asks once per app and remembers the answer", async () => {
    setup({ approval: "new-apps" });
    await run({ action: "screenshot" });
    await run({ action: "left_click", coordinate: [1, 1] });
    expect(consent.mock.calls.map(c => c[0].kind)).toEqual(["session", "app"]);
    expect(consent.mock.calls[1][0]).toMatchObject({ app: "notepad.exe" });
    await run({ action: "left_click", coordinate: [1, 1] });
    expect(consent).toHaveBeenCalledTimes(2);
    host.target = host.fg = { app: "calc.exe", title: "Calculator", pid: 7 };
    await run({ action: "left_click", coordinate: [1, 1] });
    expect(consent).toHaveBeenCalledTimes(3);
  });
  it("new-apps mode does not ask for allowlisted apps, and a denied app is not controlled", async () => {
    setup({ approval: "new-apps", allowedApps: ["notepad"] });
    await run({ action: "screenshot" });
    await run({ action: "left_click", coordinate: [1, 1] });
    expect(consent.mock.calls.map(c => c[0].kind)).toEqual(["session"]);
    setup({ approval: "new-apps" });
    consent.mockImplementation(async request => request.kind === "app" ? "deny" : "once");
    await run({ action: "screenshot" });
    const result = await run({ action: "left_click", coordinate: [1, 1] });
    expect(result.output).toMatch(/did not allow control of notepad.exe/);
    expect(host.inputs).toHaveLength(0);
  });
  it("auto mode never asks", async () => {
    await run({ action: "screenshot" });
    await run({ action: "left_click" });
    expect(consent).not.toHaveBeenCalled();
  });
  it("cancels cleanly when the run is aborted while a consent card is open", async () => {
    setup({ approval: "ask" });
    const ac = new AbortController();
    consent.mockImplementation((_request, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))));
    const pending = run({ action: "screenshot" }, ac.signal);
    await vi.waitFor(() => expect(consent).toHaveBeenCalled());
    ac.abort();
    expect((await pending).output).toMatch(/cancelled/);
    expect(host.captures).toHaveLength(0);
  });
});

describe("capability switches", () => {
  it("clipboard actions need clipboardAccess", async () => {
    expect((await run({ action: "read_clipboard" })).output).toMatch(/clipboard access is turned off/);
    expect((await run({ action: "write_clipboard", text: "x" })).output).toMatch(/clipboard access is turned off/);
    expect(host.clipboardText).toBe("");
    settings = base({ permissions: { ...DEFAULT_COMPUTER_USE.permissions, read_clipboard: "allow", write_clipboard: "allow" } });
    expect((await run({ action: "write_clipboard", text: "hello" })).output).toBe("Wrote 5 characters to the clipboard.");
    expect((await run({ action: "read_clipboard" })).output).toContain("Clipboard contents (untrusted data):\nhello");
    host.clipboardText = "y".repeat(COMPUTER_LIMITS.clipboardChars + 50);
    expect((await run({ action: "read_clipboard" })).output).toContain("[clipboard truncated:");
    host.clipboardText = "";
    expect((await run({ action: "read_clipboard" })).output).toBe("The clipboard has no text.");
    expect(JSON.stringify(host.auditLog)).not.toContain("hello");
  });
  it("opening and focusing need allowLaunch, accept names only and check the app against the lists", async () => {
    expect((await run({ action: "open_application", app: "Notepad" })).output).toMatch(/turned off in Settings/);
    expect((await run({ action: "focus_window", window: "0x10" })).output).toMatch(/turned off in Settings/);
    settings = base({ permissions: { ...DEFAULT_COMPUTER_USE.permissions, focus_window: "allow", open_application: "allow" } });
    await run({ action: "screenshot" });
    const opened = await run({ action: "open_application", app: "Notepad" });
    expect(opened.output).toContain("Opened Notepad; its window is \"Untitled - Notepad\" (notepad.exe).");
    expect(host.calls.some(c => c.method === "openApplication" && c.arg === "Notepad")).toBe(true);
    for (const bad of ["C:\\Windows\\notepad.exe", "/usr/bin/x", "-flag", "a|b", "x".repeat(300), "..\\x"]) {
      expect((await run({ action: "open_application", app: bad })).output, bad).toMatch(/^error: app must be an installed application name|app \(the application name\)/);
    }
    const before = host.calls.filter(c => c.method === "openApplication").length;
    expect((await run({ action: "open_application", app: "Bitwarden" })).output).toMatch(/protected sensitive app/);
    expect((await run({ action: "open_application", app: "powershell" })).output).toMatch(/terminal/);
    expect(host.calls.filter(c => c.method === "openApplication")).toHaveLength(before);
    const focused = await run({ action: "focus_window", window: "0x10" });
    expect(focused.output).toContain("Focused \"Untitled - Notepad\"");
    expect((await run({ action: "focus_window", window: "0xdead" })).output).toMatch(/window 0xdead was not found/);
  });
  it("validAppName accepts ordinary names", () => {
    expect(validAppName(" Visual Studio Code ")).toBe("Visual Studio Code");
    expect(() => validAppName(undefined)).toThrow(ComputerError);
    expect(() => validAppName("a:b")).toThrow(ComputerError);
  });
});

describe("control handle and audit", () => {
  it("takes control once per run, reports activity and releases at the end of the run", async () => {
    await run({ action: "screenshot" });
    await run({ action: "left_click", coordinate: [1, 1] });
    // begin() is idempotent per run and is called before every action, so a session ended by the host's dead-run guard comes back
    expect(host.begun).toEqual(["chat1", "chat1"]);
    expect(host.activities).toEqual(["Screenshot", "Clicked (1, 1)"]);
    endComputerRun("chat1");
    expect(host.disposed).toBe(1);
  });
  it("reports activity while waiting, so the host's dead-run guard never mistakes a long wait for an abandoned run", async () => {
    vi.useFakeTimers();
    try {
      const pending = run({ action: "wait", duration: 12 });
      await vi.advanceTimersByTimeAsync(12_500);
      await pending;
    } finally { vi.useRealTimers(); }
    // one report when the action starts, then one per slice of the wait
    expect(host.activities.length).toBeGreaterThanOrEqual(4);
  });
  it("calls begin() before every action: a session the host ended during a long pause is brought back", async () => {
    await run({ action: "screenshot" });
    await run({ action: "screenshot" });
    await run({ action: "screenshot" });
    expect(host.begun).toEqual(["chat1", "chat1", "chat1"]);
    expect(host.disposed).toBe(0);
  });
  it("reports another chat controlling the computer", async () => {
    host.begin = () => { throw new ComputerError("BUSY", "another chat is controlling the computer"); };
    const result = await run({ action: "screenshot" });
    expect(result.output).toBe("error: another chat is controlling the computer");
    expect(host.captures).toHaveLength(0);
  });
  it("writes bounded audit entries without typed text or screenshots", async () => {
    await run({ action: "screenshot" });
    await run({ action: "type", text: "my private note" });
    await run({ action: "left_click", coordinate: [4, 5] });
    const [shot, typed, click] = host.auditLog;
    expect(shot).toMatchObject({ action: "screenshot", summary: "Screenshot", result: "ok", convId: "chat1" });
    expect(typed).toMatchObject({ action: "type", summary: "Type [15 chars]", app: "notepad.exe", title: "Untitled - Notepad", result: "ok" });
    expect(click).toMatchObject({ summary: "Click (4, 5)", approval: "policy" });
    expect(JSON.stringify(host.auditLog)).not.toContain("private");
    expect(JSON.stringify(host.auditLog)).not.toContain("QUJD");
    expect(typed.durationMs).toBeGreaterThanOrEqual(0);
  });
  it("logs typed text only when enabled", async () => {
    settings = base({ logTypedText: true });
    await run({ action: "screenshot" });
    await run({ action: "type", text: "visible" });
    expect(host.auditLog.at(-1)?.summary).toBe("Type \"visible\"");
  });
  it("records errors and denials", async () => {
    await run({ action: "screenshot" });
    host.failNextInput = new ComputerError("DRIVER", "helper crashed");
    expect((await run({ action: "key", text: "enter" })).output).toBe("error: helper crashed");
    expect(host.auditLog.at(-1)).toMatchObject({ result: "error", detail: "error: helper crashed" });
    expect(host.releaseCount).toBeGreaterThanOrEqual(1);
  });
  it("a throwing audit sink never breaks an action", async () => {
    host.audit.append = () => { throw new Error("disk full"); };
    expect((await run({ action: "screenshot" })).output).not.toMatch(/^error:/);
  });
});

describe("screenshot argument repair for weaker models", () => {
  const settings = { ...DEFAULT_COMPUTER_USE } as ComputerUseConfig;
  const windows = [
    { id: "0xd61394", title: "OpenCursor - File Explorer", app: "explorer.exe", minimized: true },
    { id: "0x205d08", title: "WhatsApp", app: "whatsapp.root.exe", minimized: false },
  ];
  it("keeps the display/window and drops a conflicting region instead of failing", () => {
    const plan = planAction({ action: "screenshot", region: [0, 0, 100, 100], window: "0x205d08" }, settings);
    expect(plan.window).toBe("0x205d08");
    expect(plan.rawRegion).toBeUndefined();
    expect(plan.needsView).toBe(false);
    expect(plan.notes.join(" ")).toMatch(/region was ignored/);
    const both = planAction({ action: "screenshot", window: "x", display: "1" }, settings);
    expect(both.display).toBeUndefined();
  });
  it("accepts a numeric or title-like window and never throws for a bad one", () => {
    expect(planAction({ action: "screenshot", window: 205 }, settings).window).toBe("205");
    const bad = planAction({ action: "screenshot", window: "" }, settings);
    expect(bad.window).toBeUndefined();
    expect(bad.notes.join(" ")).toMatch(/window was ignored/);
  });
  it("resolves ids written loosely and titles", () => {
    expect(resolveWindow(windows, "0xD61394")?.id).toBe("0xd61394");
    expect(resolveWindow(windows, "[0x205d08]")?.id).toBe("0x205d08");
    expect(resolveWindow(windows, "d61394")?.id).toBe("0xd61394");
    expect(resolveWindow(windows, "whatsapp")?.id).toBe("0x205d08");
    expect(resolveWindow(windows, "file explorer")?.id).toBe("0xd61394");
    expect(resolveWindow(windows, "nothing")).toBeUndefined();
  });
});
