/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it } from "vitest";
import { COMPUTER_UNLIMITED, UNLIMITABLE_KEYS, UNLIMITED_CEILINGS, clampLimit, isUnlimited, limitValue } from "./limits";
import { normalizeComputerUse } from "./settings";
import { applyComputerCustom, customFromGlobal, normalizeComputerCustom } from "./custom";
import { effectiveBatchLimit, effectiveLimits } from "./policy";
import { checkLimits } from "./runState";
import { COMPUTER_LIMITS, DEFAULT_COMPUTER_USE } from "./types";
import { lenientRegion, resolveBlindPoints } from "./blind";
import { resolveSharedDisplays, describeScopeResult } from "./displayScope";

const view = { viewId: "v1", displayId: "1", origin: { x: 0, y: 0 }, physical: { width: 1920, height: 1080 }, image: { width: 1280, height: 720 }, epoch: 1 };

describe("unlimited helpers", () => {
  it("0 is unlimited, only exact zero, only for unlimitable keys", () => {
    expect(isUnlimited(0)).toBe(true);
    expect(isUnlimited(1)).toBe(false);
    expect(limitValue(0)).toBe(Infinity);
    expect(limitValue(5)).toBe(5);
    expect(clampLimit(0, [1, 10], 5, true)).toBe(COMPUTER_UNLIMITED);
    expect(clampLimit(0, [1, 10], 5, false)).toBe(1);
    expect(clampLimit(0.4, [1, 10], 5, true)).toBe(1);
    expect(clampLimit(-3, [1, 10], 5, true)).toBe(1);
    expect(clampLimit(99, [1, 10], 5, true)).toBe(10);
    expect(clampLimit("x", [1, 10], 5, true)).toBe(5);
  });
  it("every unlimitable key survives settings normalization as 0, and existing numbers stay unchanged", () => {
    for (const key of UNLIMITABLE_KEYS) {
      expect((normalizeComputerUse({ [key]: 0 }) as any)[key]).toBe(0);
    }
    const kept = normalizeComputerUse({ maxActionsPerRun: 42, maxTypeChars: 1234, inactivityTimeoutSec: 99, maxEdge: 1600 });
    expect(kept).toMatchObject({ maxActionsPerRun: 42, maxTypeChars: 1234, inactivityTimeoutSec: 99, maxEdge: 1600 });
    // non-unlimitable numbers still clamp
    expect(normalizeComputerUse({ quality: 0 }).quality).toBe(COMPUTER_LIMITS.quality[0]);
    expect(normalizeComputerUse({ stepDelayMs: -4 }).stepDelayMs).toBe(0);
  });
  it("custom rules accept 0 for unlimitable keys and fall back to the global value", () => {
    const rules = normalizeComputerCustom({ maxActionsPerRun: 0, maxTypeChars: 0, maxBatchActions: 0, maxEdge: 0 }, DEFAULT_COMPUTER_USE);
    expect(rules).toMatchObject({ maxActionsPerRun: 0, maxTypeChars: 0, maxBatchActions: 0, maxEdge: 0 });
    expect(normalizeComputerCustom({ quality: 0 }).quality).toBe(COMPUTER_LIMITS.quality[0]);
    const g = normalizeComputerUse({ maxActionsPerRun: 0 });
    expect(customFromGlobal(g).maxActionsPerRun).toBe(0);
    expect(applyComputerCustom(g, { ...customFromGlobal(g), maxActionsPerRun: 7 }).maxActionsPerRun).toBe(7);
  });
  it("effectiveLimits maps unlimited to the internal ceilings; Full access keeps the technical ceilings", () => {
    const u = normalizeComputerUse({ maxTypeChars: 0, maxClipboardChars: 0, maxScrollTicks: 0, maxWaitSeconds: 0, maxHoldSeconds: 0 });
    expect(effectiveLimits(u)).toEqual({ typeChars: UNLIMITED_CEILINGS.typeChars, clipboardChars: UNLIMITED_CEILINGS.clipboardChars, scrollTicks: UNLIMITED_CEILINGS.scrollTicks, waitSeconds: UNLIMITED_CEILINGS.waitSeconds, holdSeconds: UNLIMITED_CEILINGS.holdSeconds });
    expect(effectiveLimits({ ...u, approval: "full", fullAccessAcknowledged: true }).typeChars).toBe(COMPUTER_LIMITS.typeChars);
    expect(effectiveBatchLimit(normalizeComputerUse({ maxBatchActions: 0 }))).toBe(UNLIMITED_CEILINGS.batchActions);
    expect(effectiveBatchLimit(normalizeComputerUse({ maxBatchActions: 7 }))).toBe(7);
  });
  it("checkLimits skips unlimited checks and still applies mixed finite ones", () => {
    const state: any = { actions: 5000, stamps: Array.from({ length: 5000 }, () => Date.now()) };
    expect(checkLimits(state, { maxActionsPerRun: 0, maxActionsPerMinute: 0 })).toBeUndefined();
    expect(checkLimits(state, { maxActionsPerRun: 0, maxActionsPerMinute: 10 })).toMatch(/rate limit/);
    expect(checkLimits(state, { maxActionsPerRun: 10, maxActionsPerMinute: 0 })).toMatch(/action limit/);
  });
});

describe("settings migration", () => {
  it("the old default pause (400) becomes 0 only without settingsVersion; explicit values are kept", () => {
    expect(normalizeComputerUse({ stepDelayMs: 400 }).stepDelayMs).toBe(0);
    expect(normalizeComputerUse({ stepDelayMs: 400, settingsVersion: 2 }).stepDelayMs).toBe(400);
    expect(normalizeComputerUse({ stepDelayMs: 250 }).stepDelayMs).toBe(250);
    expect(normalizeComputerUse({}).stepDelayMs).toBe(0);
    expect(normalizeComputerUse({}).settingsVersion).toBe(2);
  });
  it("screenshotAfterAction becomes autoScreenshot", () => {
    expect(normalizeComputerUse({ screenshotAfterAction: false }).autoScreenshot).toBe("off");
    expect(normalizeComputerUse({ screenshotAfterAction: true }).autoScreenshot).toBe("on-change");
    expect(normalizeComputerUse({}).autoScreenshot).toBe("on-change");
    expect(normalizeComputerUse({ autoScreenshot: "always" }).screenshotAfterAction).toBe(true);
    expect(normalizeComputerUse({ autoScreenshot: "off" }).screenshotAfterAction).toBe(false);
    expect(normalizeComputerCustom({ screenshotAfterAction: false }).autoScreenshot).toBe("off");
  });
  it("the legacy display id becomes a custom scope; empty stays primary", () => {
    expect(normalizeComputerUse({ display: "" })).toMatchObject({ displayScope: "primary", displays: [], display: "" });
    expect(normalizeComputerUse({ display: "2" })).toMatchObject({ displayScope: "custom", displays: ["2"], display: "2" });
    expect(normalizeComputerUse({ displayScope: "all" })).toMatchObject({ displayScope: "all", display: "" });
    expect(normalizeComputerUse({ displayScope: "custom", displays: [] }).displayScope).toBe("primary");
    expect(normalizeComputerUse({ displayScope: "custom", displays: ["a", "b", "a", "bad id!"] }).displays).toEqual(["a", "b"]);
    expect(applyComputerCustom(DEFAULT_COMPUTER_USE, { ...customFromGlobal(DEFAULT_COMPUTER_USE), displayScope: "custom", displays: ["7"] }).display).toBe("7");
  });
});

describe("blind helpers", () => {
  it("resolveBlindPoints prefers image space, then physical, then clamps", () => {
    expect(resolveBlindPoints(view, [{ x: 100, y: 100 }]).space).toBe("image");
    const physical = resolveBlindPoints(view, [{ x: 1900, y: 1000 }]);
    expect(physical.space).toBe("physical");
    expect(physical.points[0]).toEqual({ x: 1267, y: 667 });
    const clamped = resolveBlindPoints(view, [{ x: 5000, y: -4 }]);
    expect(clamped.space).toBe("clamped");
    expect(clamped.points[0]).toEqual({ x: 1279, y: 0 });
    expect(clamped.notes[0]).toMatch(/requested \(5000, -4\), used \(1279, 0\)/);
  });
  it("lenientRegion swaps, rounds, clamps, enlarges and rejects only non-numbers", () => {
    expect(lenientRegion(view, [10.4, 20, 100, 90]).region).toEqual([10, 20, 100, 90]);
    expect(lenientRegion(view, [100, 100, 10, 10]).region).toEqual([10, 10, 100, 100]);
    expect(lenientRegion(view, [0, 0, 5000, 5000]).region).toEqual([0, 0, 1280, 720]);
    const tiny = lenientRegion(view, [50, 50, 52, 52]);
    expect(tiny.region[2] - tiny.region[0]).toBeGreaterThanOrEqual(8);
    expect(() => lenientRegion(view, "nope")).toThrow(/region must be/);
    expect(() => lenientRegion(view, [1, 2, "x", 4])).toThrow();
    const physicalRegion = lenientRegion(view, [0, 0, 1800, 900], { blind: true });
    expect(physicalRegion.notes.join(" ")).toMatch(/physical screen pixels/);
    expect(physicalRegion.region[2]).toBe(1200);
  });
});

describe("display scope", () => {
  const all = [{ id: "a", primary: false, index: 2 }, { id: "p", primary: true, index: 1 }, { id: "c", primary: false, index: 3 }];
  it("primary, all (primary first), custom in config order, unavailable ids and fallback", () => {
    expect(resolveSharedDisplays(all, { displayScope: "primary", displays: [] }).shared.map(d => d.id)).toEqual(["p"]);
    expect(resolveSharedDisplays(all, { displayScope: "all", displays: [] }).shared.map(d => d.id)).toEqual(["p", "a", "c"]);
    const custom = resolveSharedDisplays(all, { displayScope: "custom", displays: ["c", "gone", "a"] });
    expect(custom.shared.map(d => d.id)).toEqual(["c", "a"]);
    expect(custom.unavailable).toEqual(["gone"]);
    const none = resolveSharedDisplays(all, { displayScope: "custom", displays: ["gone"] });
    expect(none).toMatchObject({ fellBack: true, unavailable: ["gone"] });
    expect(none.shared.map(d => d.id)).toEqual(["p"]);
    expect(resolveSharedDisplays([], { displayScope: "all", displays: [] }).shared).toEqual([]);
  });
  it("describes the effective result", () => {
    expect(describeScopeResult([{ index: 1 }, { index: 2 }], "all")).toBe("The agent will see 2 displays (1, 2) as one image; black areas are outside the shared displays.");
    expect(describeScopeResult([{ index: 1 }], "primary")).toBe("The agent will see 1 display (1).");
  });
});
