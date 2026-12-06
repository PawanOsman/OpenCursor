/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { describe, expect, it, vi } from "vitest";
import { blockUnhandledSubmit, classifyMessage, createAcquire, pickEdge, shouldForwardEscape } from "./settingsFrame";

describe("settings frame message filter", () => {
  const parent = { name: "parent" };
  it("drops everything that did not come from the parent dialog", () => {
    expect(classifyMessage({ name: "other frame" }, parent, { type: "features" })).toEqual({ action: "drop" });
    expect(classifyMessage(null, parent, { __oc: "focus", edge: "last" })).toEqual({ action: "drop" });
    expect(classifyMessage(undefined, undefined, { type: "x" }).action).not.toBe("drop");
  });
  it("keeps the dialog's control messages away from React and understands focus requests", () => {
    expect(classifyMessage(parent, parent, { __oc: "focus", edge: "last" })).toEqual({ action: "control", focus: "last" });
    expect(classifyMessage(parent, parent, { __oc: "focus", edge: "first" })).toEqual({ action: "control", focus: "first" });
    expect(classifyMessage(parent, parent, { __oc: "focus", edge: "weird" })).toEqual({ action: "control", focus: "first" });
    expect(classifyMessage(parent, parent, { __oc: "anything-else" })).toEqual({ action: "control" });
  });
  it("lets the core's own messages through to the settings app", () => {
    expect(classifyMessage(parent, parent, { type: "features", features: {} })).toEqual({ action: "pass" });
    expect(classifyMessage(parent, parent, "text")).toEqual({ action: "pass" });
    expect(classifyMessage(parent, parent, null)).toEqual({ action: "pass" });
  });
});

describe("settings frame escape rule", () => {
  const base = { key: "Escape", defaultPrevented: false, nestedUi: false, expanded: false };
  it("forwards a plain Escape only", () => {
    expect(shouldForwardEscape(base)).toBe(true);
    expect(shouldForwardEscape({ ...base, key: "Enter" })).toBe(false);
    expect(shouldForwardEscape({ ...base, defaultPrevented: true })).toBe(false);
  });
  it("leaves Escape to nested dialogs, menus, open lists and expanded controls", () => {
    expect(shouldForwardEscape({ ...base, nestedUi: true })).toBe(false);
    expect(shouldForwardEscape({ ...base, expanded: true })).toBe(false);
  });
});

describe("settings frame focus edges", () => {
  it("picks the first or last tabbable item", () => {
    expect(pickEdge(["a", "b", "c"], "first")).toBe("a");
    expect(pickEdge(["a", "b", "c"], "last")).toBe("c");
    expect(pickEdge(["a", "b", "c"], undefined)).toBe("a");
    expect(pickEdge([], "last")).toBeUndefined();
  });
});

describe("acquireVsCodeApi shim", () => {
  it("wraps every message for the dialog, keeps state in memory and can be acquired once", () => {
    const parent = { postMessage: vi.fn() };
    const acquire = createAcquire(parent);
    const api = acquire();
    api.postMessage({ type: "saveFeatures", features: {} });
    expect(parent.postMessage).toHaveBeenCalledWith({ __oc: "settings", message: { type: "saveFeatures", features: {} } }, "*");
    expect(api.getState()).toBeUndefined();
    api.setState({ tab: 2 });
    expect(api.getState()).toEqual({ tab: 2 });
    expect(() => acquire()).toThrowError(/only be acquired once/);
  });

  it("requestClose asks the parent dialog to close itself", () => {
    const parent = { postMessage: vi.fn() };
    createAcquire(parent)().requestClose();
    expect(parent.postMessage).toHaveBeenCalledWith({ __oc: "close" }, "*");
  });
});

describe("settings frame form submissions", () => {
  it("cancels a submit nobody handled so the sandboxed frame can never navigate", () => {
    const preventDefault = vi.fn();
    blockUnhandledSubmit({ defaultPrevented: false, preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });
  it("leaves an already handled submit alone", () => {
    const preventDefault = vi.fn();
    blockUnhandledSubmit({ defaultPrevented: true, preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
  });
});
