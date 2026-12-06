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
import { HostPromptHost } from "./HostPromptHost";
import { vscode } from "../../shared/vscode";

vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.mocked(vscode.postMessage).mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<HostPromptHost />));
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

const ask = (prompt: Record<string, unknown>) => act(() => { window.dispatchEvent(new MessageEvent("message", { data: { type: "hostPrompt", ...prompt } })); });
const results = () => vi.mocked(vscode.postMessage).mock.calls.map(call => call[0]);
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

describe("HostPromptHost", () => {
  it("renders nothing until the core asks something", () => {
    expect(dialog()).toBeNull();
  });

  it("answers an input box with the typed text", () => {
    ask({ id: "p1", kind: "input", prompt: "Rule name", placeholder: "my-rule" });
    expect(dialog()?.textContent).toContain("Rule name");
    type(container.querySelector("input")!, "style-guide");
    act(() => button("OK").click());
    expect(results()).toEqual([{ type: "hostPromptResult", id: "p1", value: "style-guide" }]);
    expect(dialog()).toBeNull();
  });

  it("submits the input box with Enter and masks passwords", () => {
    ask({ id: "p1", kind: "input", prompt: "Token", password: true, value: "abc" });
    const input = container.querySelector("input")!;
    expect(input.type).toBe("password");
    act(() => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(results()).toEqual([{ type: "hostPromptResult", id: "p1", value: "abc" }]);
  });

  it("shows why the last answer was refused", () => {
    ask({ id: "p1", kind: "input", prompt: "Name", value: "bad name", error: "No spaces" });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("No spaces");
  });

  it("answers undefined when an input box is cancelled", () => {
    ask({ id: "p1", kind: "input", prompt: "Name" });
    act(() => button("Cancel").click());
    expect(results()).toEqual([{ type: "hostPromptResult", id: "p1", value: undefined }]);
  });

  it("answers a confirmation with the pressed button and treats Cancel as dismissed", () => {
    ask({ id: "p1", kind: "confirm", level: "warning", message: "Delete rule x?", detail: "It goes to the trash.", buttons: ["Delete"] });
    expect(dialog()?.textContent).toContain("Delete rule x?");
    expect(dialog()?.textContent).toContain("It goes to the trash.");
    act(() => button("Delete").click());
    ask({ id: "p2", kind: "confirm", level: "warning", message: "Reset?", buttons: ["Reset"] });
    act(() => button("Cancel").click());
    expect(results()).toEqual([
      { type: "hostPromptResult", id: "p1", value: "Delete" },
      { type: "hostPromptResult", id: "p2", value: undefined },
    ]);
  });

  it("shows a notice with a single OK when there is nothing to choose", () => {
    ask({ id: "p1", kind: "confirm", level: "error", message: "OpenCursor: open a workspace first.", buttons: [] });
    expect([...container.querySelectorAll("button")].map(item => item.textContent?.trim())).not.toContain("Cancel");
    act(() => button("OK").click());
    expect(results()).toEqual([{ type: "hostPromptResult", id: "p1", value: undefined }]);
  });

  it("preselects the first entry of a single pick, like the editor's list, and answers the one chosen", () => {
    ask({ id: "p1", kind: "pick", title: "Plugins", items: [{ label: "Install" }, { label: "Remove", description: "uninstall" }] });
    expect(button("OK").disabled).toBe(false);
    expect((container.querySelectorAll('input[type="radio"]')[0] as HTMLInputElement).checked).toBe(true);
    act(() => (container.querySelectorAll('input[type="radio"]')[1] as HTMLInputElement).click());
    act(() => button("OK").click());
    expect(results()).toEqual([{ type: "hostPromptResult", id: "p1", value: [1] }]);
  });

  it("answers a multi pick with every ticked index and needs at least one", () => {
    ask({ id: "p1", kind: "pick", many: true, items: [{ label: "a" }, { label: "b" }, { label: "c" }] });
    expect(button("OK").disabled).toBe(true);
    const boxes = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    act(() => { boxes[0].click(); boxes[2].click(); });
    act(() => button("OK").click());
    expect(results()).toEqual([{ type: "hostPromptResult", id: "p1", value: [0, 2] }]);
  });

  it("shows queued questions one at a time, in order", () => {
    ask({ id: "p1", kind: "confirm", level: "error", message: "First problem", buttons: [] });
    ask({ id: "p2", kind: "confirm", level: "error", message: "Second problem", buttons: [] });
    ask({ id: "p2", kind: "confirm", level: "error", message: "Second problem", buttons: [] });
    expect(dialog()?.textContent).toContain("First problem");
    act(() => button("OK").click());
    expect(dialog()?.textContent).toContain("Second problem");
    act(() => button("OK").click());
    expect(dialog()).toBeNull();
    expect(results().map(item => (item as { id: string }).id)).toEqual(["p1", "p2"]);
  });

  it("dismisses the question on Escape", () => {
    ask({ id: "p1", kind: "input", prompt: "Name" });
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(results()).toEqual([{ type: "hostPromptResult", id: "p1", value: undefined }]);
  });

  it("ignores other messages and malformed questions", () => {
    act(() => { window.dispatchEvent(new MessageEvent("message", { data: { type: "features" } })); });
    ask({ id: "p1", kind: "unknown" });
    ask({ kind: "input" });
    expect(dialog()).toBeNull();
  });
});
