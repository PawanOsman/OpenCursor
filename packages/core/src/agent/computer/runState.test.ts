/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { checkLimits, endComputerRun, forgetComputerRun, getComputerRun, peekComputerRun, recordAction, resetComputerRuns, WINDOW_MS } from "./runState";

afterEach(() => resetComputerRuns());

describe("run limits", () => {
  it("stops at maxActionsPerRun with an instruction for the model", () => {
    const state = getComputerRun("c1");
    const limits = { maxActionsPerRun: 3, maxActionsPerMinute: 100 };
    for (let i = 0; i < 3; i++) { expect(checkLimits(state, limits)).toBeUndefined(); recordAction(state); }
    expect(checkLimits(state, limits)).toMatch(/action limit reached \(3\/run\).*ask the user/);
  });
  it("applies a sliding per-minute window", () => {
    const state = getComputerRun("c1");
    const limits = { maxActionsPerRun: 100, maxActionsPerMinute: 2 };
    const t0 = 1_000_000;
    recordAction(state, t0);
    recordAction(state, t0 + 1000);
    expect(checkLimits(state, limits, t0 + 2000)).toMatch(/rate limit reached \(2\/minute\).*about 58s/);
    expect(checkLimits(state, limits, t0 + WINDOW_MS - 1)).toMatch(/rate limit/);
    expect(checkLimits(state, limits, t0 + WINDOW_MS)).toBeUndefined();
    expect(checkLimits(state, limits, t0 + WINDOW_MS + 1000)).toBeUndefined();
  });
  it("reads the limits at every check so settings changes apply to a run in progress", () => {
    const state = getComputerRun("c1");
    for (let i = 0; i < 5; i++) recordAction(state);
    expect(checkLimits(state, { maxActionsPerRun: 5, maxActionsPerMinute: 100 })).toBeDefined();
    expect(checkLimits(state, { maxActionsPerRun: 6, maxActionsPerMinute: 100 })).toBeUndefined();
  });
});

describe("run lifetime", () => {
  it("keeps consent for the chat but resets counters, view and handle when a run ends", () => {
    const state = getComputerRun("chat");
    const dispose = vi.fn();
    const stop = vi.fn();
    state.sessionConsent = true;
    state.consentedApps.add("notepad");
    state.handle = { dispose, activity: vi.fn() };
    state.stopListener = { dispose: stop };
    state.view = { viewId: "v", displayId: "1", origin: { x: 0, y: 0 }, physical: { width: 1, height: 1 }, image: { width: 1, height: 1 }, epoch: 1 };
    recordAction(state);
    endComputerRun("chat");
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
    const again = getComputerRun("chat");
    expect(again).toBe(state);
    expect(again.actions).toBe(0);
    expect(again.view).toBeUndefined();
    expect(again.handle).toBeUndefined();
    expect(again.sessionConsent).toBe(true);
    expect(again.consentedApps.has("notepad")).toBe(true);
  });
  it("ending twice is harmless", () => {
    getComputerRun("x");
    endComputerRun("x");
    endComputerRun("x");
    endComputerRun("unknown");
  });
  it("forget drops consent too", () => {
    getComputerRun("x").sessionConsent = true;
    forgetComputerRun("x");
    expect(peekComputerRun("x")).toBeUndefined();
    expect(getComputerRun("x").sessionConsent).toBe(false);
  });
  it("is isolated per chat", () => {
    getComputerRun("a").sessionConsent = true;
    expect(getComputerRun("b").sessionConsent).toBe(false);
  });
  it("bounds memory by forgetting the least recently used chats", () => {
    for (let i = 0; i < 130; i++) getComputerRun(`chat${i}`).sessionConsent = true;
    expect(peekComputerRun("chat0")).toBeUndefined();
    expect(peekComputerRun("chat129")?.sessionConsent).toBe(true);
  });
});
