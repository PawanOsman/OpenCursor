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
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AttachmentMenu } from "./AttachmentMenu";
import { setMotionPreference } from "../../shared/motionPreference";

let root: Root, container: HTMLDivElement;
const files = vi.fn();
const trigger = () => container.querySelector<HTMLButtonElement>(".attach-btn")!;
const surface = () => document.querySelector<HTMLDivElement>(".attachment-menu");
const items = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
function key(target: HTMLElement, key: string, shiftKey = false) {
  const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  act(() => target.dispatchEvent(event));
  return event;
}
function click(element: HTMLElement) { act(() => element.click()); }
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setMotionPreference("reduced");
  files.mockClear();
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  act(() => root.render(<AttachmentMenu onFiles={files} />));
});
afterEach(() => {
  act(() => root.unmount()); container.remove(); setMotionPreference("full");
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

it("opens accessible attachment choices and dispatches the chosen file type synchronously", () => {
  expect(trigger().getAttribute("aria-label")).toBe("Attach images or files");
  click(trigger());
  expect(surface()?.parentElement).toBe(document.body);
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  expect(surface()?.dataset.state).toBe("open");
  expect(items().map(item => item.textContent)).toEqual(["Attach files", "Attach images"]);
  expect(document.activeElement).toBe(items()[0]);
  click(items()[0]);
  expect(files).toHaveBeenCalledWith(false);
  expect(surface()).toBeNull();
  expect(document.activeElement).toBe(trigger());
  click(trigger()); click(items()[1]);
  expect(files).toHaveBeenLastCalledWith(true);
  expect(files).toHaveBeenCalledTimes(2);
});

it("supports roving menu focus, Escape, and an untrapped Tab back through the composer", () => {
  key(trigger(), "ArrowUp"); expect(document.activeElement).toBe(items()[1]);
  key(items()[1], "ArrowDown"); expect(document.activeElement).toBe(items()[0]);
  key(items()[0], "ArrowUp"); expect(document.activeElement).toBe(items()[1]);
  key(items()[1], "Home"); expect(document.activeElement).toBe(items()[0]);
  key(items()[0], "End"); expect(document.activeElement).toBe(items()[1]);
  key(items()[1], "Escape"); expect(surface()).toBeNull(); expect(document.activeElement).toBe(trigger());
  key(trigger(), "ArrowDown");
  expect(key(items()[0], "Tab").defaultPrevented).toBe(false);
  expect(surface()).toBeNull(); expect(document.activeElement).toBe(trigger());
  expect(files).not.toHaveBeenCalled();
});

it("dismisses on outside pointer or focus without stealing that focus", () => {
  const outside = document.createElement("button"); document.body.appendChild(outside);
  try {
    click(trigger());
    act(() => outside.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(surface()).toBeNull();
    click(trigger()); act(() => outside.focus());
    expect(surface()).toBeNull(); expect(document.activeElement).toBe(outside);
  } finally { outside.remove(); }
});

it("uses the shared popup animation: open, an inert exit, and a rapid reopen", () => {
  act(() => setMotionPreference("full"));
  vi.stubGlobal("innerHeight", 700);
  vi.spyOn(trigger(), "getBoundingClientRect").mockImplementation(() => ({ left: 20, bottom: 650, top: 622, right: 48, width: 28, height: 28, x: 20, y: 622, toJSON() {} }));
  click(trigger());
  expect(surface()?.dataset.state).toBe("open");
  expect(surface()?.dataset.side).toBe("top");
  expect(document.activeElement).toBe(items()[0]);
  key(items()[0], "Escape");
  expect(surface()?.dataset.state).toBe("closing");
  expect(surface()?.hasAttribute("inert")).toBe(true);
  expect(surface()?.getAttribute("aria-hidden")).toBe("true");
  expect(surface()?.style.pointerEvents).toBe("none");
  click(items()[0]); expect(files).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(60)); click(trigger());
  expect(surface()?.dataset.state).toBe("open");
  expect(surface()?.hasAttribute("inert")).toBe(false);
  act(() => vi.advanceTimersByTime(200)); expect(surface()).not.toBeNull();
  key(items()[0], "Escape");
  act(() => vi.advanceTimersByTime(119)); expect(surface()).not.toBeNull();
  act(() => vi.advanceTimersByTime(1)); expect(surface()).toBeNull();
});

it("sits above the button, falls below it without room, and stays inside the viewport", () => {
  vi.stubGlobal("innerWidth", 375); vi.stubGlobal("innerHeight", 700);
  let left = 340, top = 622, bottom = 650;
  vi.spyOn(trigger(), "getBoundingClientRect").mockImplementation(() => ({ left, bottom, top, right: left + 28, width: 28, height: bottom - top, x: left, y: top, toJSON() {} }));
  click(trigger());
  expect(surface()?.style.left).toBe("147px");
  expect(surface()?.style.bottom).toBe("84px");
  expect(surface()?.style.width).toBe("220px");
  left = 16; top = 20; bottom = 48;
  act(() => window.dispatchEvent(new Event("scroll")));
  expect(surface()?.dataset.side).toBe("bottom");
  expect(surface()?.style.top).toBe("54px");
  vi.stubGlobal("innerWidth", 180);
  act(() => window.dispatchEvent(new Event("resize")));
  expect(surface()?.style.left).toBe("8px");
  expect(surface()?.style.width).toBe("164px");
});

it("removes the menu immediately when motion is reduced and closes on a second press", () => {
  click(trigger()); expect(surface()?.dataset.state).toBe("open");
  click(trigger()); act(() => vi.advanceTimersByTime(120)); expect(surface()).toBeNull();
});

it("offers mention and slash-command actions only when given, and focus moves on after choosing one", () => {
  const mention = vi.fn(), command = vi.fn();
  act(() => root.render(<AttachmentMenu onFiles={files} onMention={mention} onCommand={command} />));
  expect(trigger().getAttribute("aria-label")).toBe("Add to message");
  click(trigger());
  expect(items().map(item => item.textContent)).toEqual(["Attach files", "Attach images", "Mention a file or folder", "Slash commands"]);
  expect(surface()?.querySelectorAll("[role=menuitem]").length).toBe(4);
  key(items()[0], "End"); expect(document.activeElement).toBe(items()[3]);
  key(items()[3], "ArrowDown"); expect(document.activeElement).toBe(items()[0]);
  click(items()[2]);
  expect(mention).toHaveBeenCalledTimes(1);
  expect(surface()).toBeNull();
  expect(document.activeElement).not.toBe(trigger());
  click(trigger()); click(items()[3]);
  expect(command).toHaveBeenCalledTimes(1);
  expect(files).not.toHaveBeenCalled();
});
