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
import type { DesktopSettingsApi, SettingsModalEvent } from "../../../shared/desktopApi";
import { setMotionPreference } from "../../../shared/motionPreference";

const lock = vi.hoisted(() => ({ calls: [] as boolean[] }));
vi.mock("../overlay", () => ({ useOverlayLock: (active: boolean) => { lock.calls.push(active); } }));

import { enqueue, frameSource, isRelayable, SettingsModal } from "./SettingsModal";

let root: Root, container: HTMLDivElement, gear: HTMLButtonElement;
let emit: (event: SettingsModalEvent) => void;
let deliver: (message: unknown) => void;
let api: DesktopSettingsApi & { post: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };

function makeApi() {
  const events = new Set<(event: SettingsModalEvent) => void>();
  const messages = new Set<(message: unknown) => void>();
  emit = event => act(() => { for (const listener of events) listener(event); });
  deliver = message => { for (const listener of messages) listener(message); };
  return {
    open: vi.fn(async () => {}), close: vi.fn(), post: vi.fn(),
    onMessage: (listener: (message: unknown) => void) => { messages.add(listener); return () => { messages.delete(listener); }; },
    onEvent: (listener: (event: SettingsModalEvent) => void) => { events.add(listener); return () => { events.delete(listener); }; },
  } as typeof api;
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Settings"]');
const frame = () => document.querySelector<HTMLIFrameElement>(".dk-settings-frame")!;
const fromFrame = (data: unknown, source: unknown = frame().contentWindow) =>
  act(() => { window.dispatchEvent(new MessageEvent("message", { data, source: source as Window })); });
const key = (target: Element, name: string) => act(() => { target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setMotionPreference("reduced");
  lock.calls = [];
  container = document.createElement("div");
  gear = document.createElement("button");
  gear.setAttribute("data-dk", "settings");
  document.body.append(gear, container);
  gear.focus();
  api = makeApi();
  root = createRoot(container);
  act(() => root.render(<SettingsModal api={api} />));
});
afterEach(() => { act(() => root.unmount()); container.remove(); gear.remove(); setMotionPreference("full"); vi.unstubAllGlobals(); });

describe("SettingsModal", () => {
  it("renders nothing while closed", () => {
    expect(dialog()).toBeNull();
    expect(lock.calls[lock.calls.length - 1]).toBe(false);
  });

  it("opens as a labelled modal dialog over the page, in a sandboxed frame", () => {
    emit({ type: "open" });
    const d = dialog()!;
    expect(d.getAttribute("aria-modal")).toBe("true");
    expect(d.closest(".modal-overlay")).toBeTruthy();
    expect(frame().getAttribute("title")).toBe("Settings");
    expect(frame().getAttribute("sandbox")).toBe("allow-scripts allow-same-origin allow-forms");
    expect(frame().getAttribute("src")).toBe("settings.html");
    expect(document.activeElement).toBe(frame());
    expect(d.querySelector('[aria-label="Close settings"]')).toBeTruthy();
  });

  it("holds the overlay lock while open and releases it afterwards", () => {
    emit({ type: "open" });
    expect(lock.calls[lock.calls.length - 1]).toBe(true);
    key(dialog()!, "Escape");
    expect(lock.calls[lock.calls.length - 1]).toBe(false);
  });

  it("closes on Escape, tells the host, and returns focus to the opener", () => {
    emit({ type: "open" });
    key(dialog()!, "Escape");
    expect(dialog()).toBeNull();
    expect(api.close).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(gear);
  });

  it("closes on the close button and on a backdrop press, not on a card press", () => {
    emit({ type: "open" });
    act(() => { dialog()!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
    expect(dialog()).toBeTruthy();
    const overlay = document.querySelector<HTMLElement>(".modal-overlay")!;
    act(() => { overlay.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
    expect(dialog()).toBeNull();
    emit({ type: "open" });
    act(() => { document.querySelector<HTMLButtonElement>('[aria-label="Close settings"]')!.click(); });
    expect(dialog()).toBeNull();
    expect(api.close).toHaveBeenCalledTimes(2);
  });

  it("closes when the settings page reports Escape", () => {
    emit({ type: "open" });
    fromFrame({ __oc: "escape" });
    expect(dialog()).toBeNull();
    expect(api.close).toHaveBeenCalled();
  });

  it("closes when the settings page asks to close after a successful save", () => {
    emit({ type: "open" });
    fromFrame({ __oc: "close" });
    expect(dialog()).toBeNull();
    expect(api.close).toHaveBeenCalled();
  });

  it("ignores Escape that a nested control already handled", () => {
    emit({ type: "open" });
    const inner = document.createElement("input");
    dialog()!.append(inner);
    inner.addEventListener("keydown", event => event.preventDefault());
    key(inner, "Escape");
    expect(dialog()).toBeTruthy();
  });

  it("an open event while open only focuses the dialog", () => {
    emit({ type: "open" });
    const first = frame();
    gear.focus();
    emit({ type: "open" });
    expect(frame()).toBe(first);
    expect(document.activeElement).toBe(first);
  });

  it("a host close event hides the dialog without echoing close", () => {
    emit({ type: "open" });
    emit({ type: "close" });
    expect(dialog()).toBeNull();
    expect(api.close).not.toHaveBeenCalled();
  });

  it("traps focus: the end sentinel goes to the close button, the start sentinel asks the page for its last control", () => {
    emit({ type: "open" });
    const post = vi.fn();
    frame().contentWindow!.postMessage = post;
    const end = dialog()!.querySelector<HTMLElement>('[data-edge="end"]')!;
    act(() => { end.focus(); });
    expect(document.activeElement).toBe(document.querySelector('[aria-label="Close settings"]'));
    const start = dialog()!.querySelector<HTMLElement>('[data-edge="start"]')!;
    act(() => { start.focus(); });
    expect(post).toHaveBeenCalledWith({ __oc: "focus", edge: "last" }, "*");
    // focusable sentinels are not hidden from assistive technology (axe: aria-hidden-focus) and say what they are
    expect(dialog()!.querySelectorAll("[data-edge][aria-hidden='true']")).toHaveLength(0);
    expect([...dialog()!.querySelectorAll("[data-edge]")].map(el => el.getAttribute("aria-label"))).toEqual(["Start of settings dialog", "End of settings dialog"]);
  });

  it("closes on Escape even when focus is on non-focusable chrome or the page behind (document-level handler)", () => {
    emit({ type: "open" });
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(dialog()).toBeNull();
    expect(api.close).toHaveBeenCalledTimes(1);
  });

  it("does not close on Escape that something already handled, or on other keys", () => {
    emit({ type: "open" });
    const handled = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    handled.preventDefault();
    act(() => { document.body.dispatchEvent(handled); });
    act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true })); });
    expect(dialog()).toBeTruthy();
  });

  it("makes the page behind inert while open, restores it on close and pulls a stray focus back into the dialog", () => {
    const behind = document.createElement("main");
    const button = document.createElement("button");
    behind.append(button);
    container.before(behind);
    // siblings of the overlay are inert: render them next to it
    const overlayParent = container;
    const sibling = document.createElement("div");
    overlayParent.append(sibling);
    emit({ type: "open" });
    expect(sibling.hasAttribute("inert")).toBe(true);
    act(() => { button.focus(); });
    expect(dialog()!.contains(document.activeElement)).toBe(true);
    key(dialog()!, "Escape");
    expect(dialog()).toBeNull();
    expect(sibling.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(gear);
    behind.remove();
  });

  it("restores focus to the opener after a backdrop press (the press must not blur to <body>)", () => {
    emit({ type: "open" });
    const overlay = document.querySelector<HTMLElement>(".modal-overlay")!;
    const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    act(() => { overlay.dispatchEvent(mousedown); });
    expect(mousedown.defaultPrevented).toBe(true);
    // a press inside the card keeps its normal behaviour
    const inside = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    act(() => { dialog()!.dispatchEvent(inside); });
    expect(inside.defaultPrevented).toBe(false);
    act(() => { overlay.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(gear);
  });

  it("explains a settings page that never loads instead of leaving a blank dialog", () => {
    vi.useFakeTimers();
    try {
      emit({ type: "open" });
      expect(document.querySelector(".dk-settings-fail")).toBeNull();
      act(() => { vi.advanceTimersByTime(10_500); });
      expect(document.querySelector(".dk-settings-fail")?.getAttribute("role")).toBe("alert");
      fromFrame({ __oc: "ready" });
      expect(document.querySelector(".dk-settings-fail")).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  describe("message relay", () => {
    it("forwards valid frame messages to the host", () => {
      emit({ type: "open" });
      fromFrame({ __oc: "settings", message: { type: "getSettings" } });
      expect(api.post).toHaveBeenCalledWith({ type: "getSettings" });
    });

    it("ignores messages from other windows and malformed or oversized ones", () => {
      emit({ type: "open" });
      fromFrame({ __oc: "settings", message: { type: "getSettings" } }, window);
      fromFrame({ __oc: "settings", message: { type: "getSettings" } }, null);
      for (const message of [null, "x", [], {}, { type: 1 }, { type: "" }, { type: "t".repeat(65) }, { type: "big", data: "x".repeat(5 * 1024 * 1024) }]) fromFrame({ __oc: "settings", message });
      fromFrame("plain");
      fromFrame({ type: "getSettings" });
      expect(api.post).not.toHaveBeenCalled();
    });

    it("queues core messages until the page is ready, coalescing navigate, then flushes in order", () => {
      emit({ type: "open" });
      const post = vi.fn();
      frame().contentWindow!.postMessage = post;
      deliver({ type: "modelsFetched" });
      deliver({ type: "navigate", section: "providers" });
      deliver({ type: "usageData" });
      deliver({ type: "navigate", section: "mcp" });
      expect(post).not.toHaveBeenCalled();
      fromFrame({ __oc: "ready" });
      expect(post.mock.calls.map(call => call[0])).toEqual([
        { type: "modelsFetched" }, { type: "usageData" }, { type: "navigate", section: "mcp" }, { __oc: "scheme", dark: false }, { __oc: "focus", edge: "first" },
      ]);
      deliver({ type: "saveSuccess" });
      expect(post.mock.calls[post.mock.calls.length - 1]).toEqual([{ type: "saveSuccess" }, "*"]);
    });

    it("stops listening after it closes", () => {
      emit({ type: "open" });
      const old = frame().contentWindow;
      key(dialog()!, "Escape");
      fromFrame({ __oc: "settings", message: { type: "late" } }, old);
      expect(api.post).not.toHaveBeenCalled();
    });
  });

  it("gives every opening a fresh settings page", () => {
    emit({ type: "open" });
    const first = frame();
    key(dialog()!, "Escape");
    emit({ type: "open" });
    expect(frame()).not.toBe(first);
  });

  it("keeps the dialog for its exit animation when motion is on", () => {
    setMotionPreference("full");
    vi.useFakeTimers();
    try {
      emit({ type: "open" });
      act(() => { dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
      expect(document.querySelector(".dk-settings-overlay")?.getAttribute("data-state")).toBe("closing");
      act(() => { vi.advanceTimersByTime(400); });
      expect(dialog()).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});

describe("helpers", () => {
  it("loads the frame from the separate oc-settings origin in the desktop app (file:) and from a relative page elsewhere", () => {
    // Regression: a same-directory file: frame shares the chat window's origin and could reach parent.desktop.
    expect(frameSource("file:")).toBe("oc-settings://app/settings.html");
    expect(frameSource("http:")).toBe("settings.html");
    expect(frameSource(undefined)).toBe("settings.html");
  });
  it("validates relayable messages", () => {
    expect(isRelayable({ type: "a" })).toBe(true);
    expect(isRelayable([])).toBe(false);
    const loop: Record<string, unknown> = { type: "a" };
    loop.self = loop;
    expect(isRelayable(loop)).toBe(false);
  });
  it("bounds the queue and keeps only the newest navigate", () => {
    let queue: unknown[] = [];
    for (let i = 0; i < 300; i++) queue = enqueue(queue, { type: "m", i });
    expect(queue).toHaveLength(200);
    expect((queue[0] as { i: number }).i).toBe(100);
    queue = enqueue(enqueue(queue, { type: "navigate", section: "a" }), { type: "navigate", section: "b" });
    expect(queue.filter(item => (item as { type: string }).type === "navigate")).toEqual([{ type: "navigate", section: "b" }]);
  });
});
