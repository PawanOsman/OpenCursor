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
import type { DesktopPromptApi } from "../../../shared/desktopApi";
import { HostPromptHost } from "./HostPromptHost";

let root: Root;
let container: HTMLDivElement;
let opener: HTMLButtonElement;
let questionListener: ((question: unknown) => void) | undefined;
let cancelListener: ((event: { id?: string }) => void) | undefined;
const api = { ready: vi.fn(), answer: vi.fn(), onQuestion: vi.fn(), onCancel: vi.fn() };

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const fn of Object.values(api)) fn.mockReset();
  api.onQuestion.mockImplementation((listener: (question: unknown) => void) => { questionListener = listener; return () => { questionListener = undefined; }; });
  api.onCancel.mockImplementation((listener: (event: { id?: string }) => void) => { cancelListener = listener; return () => { cancelListener = undefined; }; });
  container = document.createElement("div");
  document.body.append(container);
  opener = document.createElement("button");
  opener.textContent = "opener";
  document.body.append(opener);
  opener.focus();
  root = createRoot(container);
  act(() => root.render(<HostPromptHost api={api as unknown as DesktopPromptApi} />));
});
afterEach(() => { act(() => root.unmount()); container.remove(); opener.remove(); });

const ask = (question: Record<string, unknown>) => act(() => { questionListener!(question); });
const dialog = () => container.querySelector<HTMLElement>('[role="dialog"]');
function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(item => item.textContent?.trim() === label);
  if (!found) throw new Error(`Button not found: ${label}`);
  return found;
}
function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const escape = () => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });

describe("main window prompt host", () => {
  it("announces itself once mounted and renders nothing until asked", () => {
    expect(api.ready).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });

  it("is a modal dialog that focuses its field and returns focus to the opener", () => {
    ask({ id: "m1", kind: "input", prompt: "Rule name" });
    expect(dialog()?.getAttribute("aria-modal")).toBe("true");
    expect(dialog()?.closest("[data-host-prompt]")).not.toBeNull();
    expect(document.activeElement).toBe(container.querySelector("input"));
    act(() => button("Cancel").click());
    expect(document.activeElement).toBe(opener);
  });

  it("answers an input box with the typed text and masks passwords", () => {
    ask({ id: "m1", kind: "input", prompt: "Token", password: true, value: "abc" });
    const input = container.querySelector("input")!;
    expect(input.type).toBe("password");
    type(input, "secret");
    act(() => button("OK").click());
    expect(api.answer).toHaveBeenCalledWith("m1", "secret");
    expect(dialog()).toBeNull();
  });

  it("answers undefined on Escape and on a backdrop click", () => {
    ask({ id: "m1", kind: "input", prompt: "Name" });
    escape();
    expect(api.answer).toHaveBeenLastCalledWith("m1", undefined);
    ask({ id: "m2", kind: "input", prompt: "Name" });
    const overlay = container.querySelector(".modal-overlay") as HTMLElement;
    act(() => { overlay.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })); overlay.click(); });
    expect(api.answer).toHaveBeenLastCalledWith("m2", undefined);
  });

  it("does not dismiss when a press inside the card is released on the backdrop", () => {
    ask({ id: "m1", kind: "input", prompt: "Name" });
    const overlay = container.querySelector(".modal-overlay") as HTMLElement;
    act(() => {
      container.querySelector("input")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      overlay.click(); // the click a browser reports for a drag that ends on the backdrop: its target is the common ancestor
    });
    expect(api.answer).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
  });

  it("raises above the Settings dialog and freezes it while open", () => {
    const settings = document.createElement("div");
    settings.className = "dk-settings-overlay";
    document.body.append(settings);
    ask({ id: "m1", kind: "input", prompt: "Name" });
    expect(settings.hasAttribute("inert")).toBe(true);
    act(() => button("Cancel").click());
    expect(settings.hasAttribute("inert")).toBe(false);
    settings.remove();
  });

  it("pulls focus back when the page grabs it right after a resent prompt mounted", () => {
    vi.useFakeTimers();
    try {
      ask({ id: "m1", kind: "input", prompt: "Name" });
      act(() => opener.focus());
      // jsdom delivers focusin; simulate a focus that no event reported by moving it silently
      (document.activeElement as HTMLElement).blur();
      act(() => { vi.advanceTimersByTime(300); });
      expect(dialog()!.contains(document.activeElement)).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it("keeps Tab inside the dialog", () => {
    ask({ id: "m1", kind: "input", prompt: "Name" });
    button("OK").focus();
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })); });
    expect(dialog()!.contains(document.activeElement)).toBe(true);
    opener.focus();
    expect(dialog()!.contains(document.activeElement)).toBe(true);
  });

  it("answers a single pick with the chosen index and a multi pick with every chosen index", () => {
    ask({ id: "m1", kind: "pick", title: "Plugins", items: [{ label: "a" }, { label: "b", description: "second" }] });
    act(() => (container.querySelectorAll('input[type="radio"]')[1] as HTMLInputElement).click());
    act(() => button("OK").click());
    expect(api.answer).toHaveBeenLastCalledWith("m1", [1]);
    ask({ id: "m2", kind: "pick", many: true, items: [{ label: "a" }, { label: "b" }, { label: "c" }] });
    act(() => (container.querySelectorAll('input[type="checkbox"]')[0] as HTMLInputElement).click());
    act(() => (container.querySelectorAll('input[type="checkbox"]')[2] as HTMLInputElement).click());
    act(() => button("OK").click());
    expect(api.answer).toHaveBeenLastCalledWith("m2", [0, 2]);
  });

  it("answers a confirmation with the pressed button and starts a destructive one on Cancel", () => {
    ask({ id: "m1", kind: "confirm", level: "warning", message: "Stop active agents and close?", detail: "Cannot be undone.", buttons: ["Stop and close"] });
    expect(dialog()?.textContent).toContain("Stop active agents and close?");
    expect(document.activeElement).toBe(button("Cancel"));
    act(() => button("Stop and close").click());
    expect(api.answer).toHaveBeenLastCalledWith("m1", "Stop and close");
  });

  it("shows an error notice with a single OK", () => {
    ask({ id: "m1", kind: "confirm", level: "error", message: "OpenCursor: open a workspace first.", buttons: [] });
    expect(document.activeElement).toBe(button("OK"));
    act(() => button("OK").click());
    expect(api.answer).toHaveBeenLastCalledWith("m1", undefined);
  });

  it("shows questions one at a time, in order, and drops a duplicate id", () => {
    ask({ id: "m1", kind: "input", prompt: "First" });
    ask({ id: "m1", kind: "input", prompt: "First" });
    ask({ id: "m2", kind: "input", prompt: "Second" });
    expect(dialog()?.textContent).toContain("First");
    act(() => button("Cancel").click());
    expect(dialog()?.textContent).toContain("Second");
    act(() => button("Cancel").click());
    expect(api.answer).toHaveBeenCalledTimes(2);
    expect(dialog()).toBeNull();
  });

  it("removes a question the host withdrew, or all of them", () => {
    ask({ id: "m1", kind: "input", prompt: "First" });
    ask({ id: "m2", kind: "input", prompt: "Second" });
    act(() => cancelListener!({ id: "m1" }));
    expect(dialog()?.textContent).toContain("Second");
    act(() => cancelListener!({}));
    expect(dialog()).toBeNull();
    expect(api.answer).not.toHaveBeenCalled();
  });

  it("ignores malformed messages", () => {
    ask({ id: "m1", kind: "pick" });
    ask({ kind: "input" });
    ask({ id: "m3", kind: "launch-missiles" });
    expect(dialog()).toBeNull();
  });

  it("shows a read-only viewer with the file name, line count, line numbers and a copy button", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    ask({ id: "m1", kind: "view", title: "notes.txt", text: "one\ntwo\nthree", line: 2 });
    expect(dialog()?.querySelector("h2")?.textContent).toBe("notes.txt");
    expect(dialog()?.textContent).toContain("3 lines");
    expect(container.querySelector(".dk-viewer-gutter")?.textContent).toBe("1\n2\n3");
    expect(container.querySelector(".dk-viewer-code")?.textContent).toBe("one\ntwo\nthree");
    expect(container.querySelector("textarea, input")).toBeNull();
    await act(async () => { button("Copy").click(); });
    expect(writeText).toHaveBeenCalledWith("one\ntwo\nthree");
    act(() => button("Close").click());
    expect(api.answer).toHaveBeenLastCalledWith("m1", undefined);
  });

  it("says when the viewer text was cut", () => {
    ask({ id: "m1", kind: "view", title: "big.log", text: "x\ny", truncated: true, firstLine: 59990, totalLines: 60000, line: 59995 });
    expect(dialog()?.textContent).toContain("Showing lines 59,991 to 59,992 of 60,000");
    expect(container.querySelector(".dk-viewer-gutter")?.textContent).toBe("59991\n59992");
  });

  it("highlights the revealed range and reports a line past the end", () => {
    ask({ id: "m1", kind: "view", title: "a.txt", text: "a\nb\nc\nd", line: 1, endLine: 2 });
    const mark = container.querySelector<HTMLElement>("[data-viewer-mark]")!;
    expect(mark.style.height).toBe("36px");
    act(() => button("Close").click());
    ask({ id: "m2", kind: "view", title: "b.txt", text: "a\nb", line: 40 });
    expect(container.querySelector("[data-viewer-mark]")).toBeNull();
    expect(dialog()?.textContent).toContain("Line 41 is past the end");
  });

  it("shows a priority question first and does not refuse it when the queue is full", () => {
    for (let index = 0; index < 24; index += 1) ask({ id: "q" + index, kind: "input", prompt: "Q" + index });
    ask({ id: "extra", kind: "input", prompt: "Extra" });
    ask({ id: "quit", kind: "confirm", level: "warning", message: "Stop active agents and close?", buttons: ["Stop and close"], priority: true });
    expect(dialog()?.textContent).toContain("Stop active agents and close?");
    act(() => button("Cancel").click());
    expect(dialog()?.textContent).toContain("Q0");
  });

  it("queues only a few text viewers", () => {
    for (let index = 0; index < 5; index += 1) ask({ id: "v" + index, kind: "view", title: "f" + index, text: "x" });
    for (let index = 0; index < 3; index += 1) { expect(dialog()?.querySelector("h2")?.textContent).toBe("f" + index); act(() => button("Close").click()); }
    expect(dialog()).toBeNull();
  });

  it("starts a confirmation with several choices on Cancel, so one Enter never picks a persistent choice", () => {
    ask({ id: "m1", kind: "confirm", level: "warning", message: "Allow?", buttons: ["Allow once", "Always allow"] });
    expect(document.activeElement).toBe(button("Cancel"));
    act(() => button("Cancel").click());
    ask({ id: "m2", kind: "confirm", level: "info", message: "Open it?", buttons: ["Open File"] });
    expect(document.activeElement).toBe(button("Open File"));
  });

  it("stacks many buttons and tolerates duplicate labels", () => {
    ask({ id: "m1", kind: "confirm", level: "info", message: "Pick", buttons: ["A", "A", "B", "C", "D"] });
    expect(container.querySelector(".modal-actions")?.className).toContain("is-stacked");
    expect([...container.querySelectorAll(".modal-actions button")].map(item => item.textContent)).toEqual(["Cancel", "A", "A", "B", "C", "D"]);
  });
});
