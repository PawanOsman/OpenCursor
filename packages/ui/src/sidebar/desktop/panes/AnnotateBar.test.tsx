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
import { AnnotateBar, shortcutTool, type AnnotateBarProps } from "./AnnotateBar";
import { annReducer, DEFAULT_STYLE, initialAnn, type Tool } from "./annotateModel";

let root: Root;
let container: HTMLDivElement;

function props(over: Partial<AnnotateBarProps> = {}): AnnotateBarProps {
  return {
    tool: "pen", onTool: vi.fn(), style: DEFAULT_STYLE, onStyle: vi.fn(), stamp: "✔", onStamp: vi.fn(), blurMode: "pixelate", onBlurMode: vi.fn(),
    state: initialAnn(), dispatch: vi.fn(), onCopy: vi.fn(), onSave: vi.fn(), onAddToChat: vi.fn(), onDone: vi.fn(), ...over,
  };
}
const render = (p: AnnotateBarProps) => act(() => root.render(<AnnotateBar {...p} />));
const byLabel = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
const text = (t: string) => [...container.querySelectorAll("button")].find(b => b.textContent === t) as HTMLButtonElement;

beforeEach(() => { container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });

describe("AnnotateBar", () => {
  it("is a labelled toolbar with one pressed tool and a shortcut in every tooltip", () => {
    render(props());
    const bar = container.querySelector('[role="toolbar"]')!;
    expect(bar.getAttribute("aria-label")).toBe("Annotation tools");
    const tools = [...bar.querySelectorAll<HTMLButtonElement>('button[role="radio"]')];
    expect(tools).toHaveLength(14);
    expect(tools.filter(t => t.getAttribute("aria-pressed") === "true").map(t => t.getAttribute("aria-label"))).toEqual(["Pen (P)"]);
    for (const t of tools) expect(t.title).toMatch(/\([A-Z]\)$/);
    // Roving tabindex: only the current stop is tabbable.
    expect(tools.filter(t => t.tabIndex === 0)).toHaveLength(1);
  });

  it("selects tools by click and moves between them with the arrow keys", () => {
    const onTool = vi.fn();
    render(props({ onTool }));
    act(() => { byLabel("Rectangle (R)")!.click(); });
    expect(onTool).toHaveBeenCalledWith("rect" satisfies Tool);
    const first = container.querySelector<HTMLButtonElement>('button[role="radio"]')!;
    act(() => { first.focus(); first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(container.querySelectorAll('button[role="radio"]')[1]);
  });

  it("undo, redo and clear follow the history", () => {
    const dispatch = vi.fn();
    render(props({ dispatch }));
    expect(byLabel("Undo (Ctrl+Z)")!.disabled).toBe(true);
    expect(byLabel("Redo (Ctrl+Shift+Z)")!.disabled).toBe(true);
    expect(byLabel("Clear all")!.disabled).toBe(true);
    const state = annReducer(initialAnn(), { type: "add", object: { type: "rect", rect: { x: 0, y: 0, width: 10, height: 10 }, style: DEFAULT_STYLE } });
    render(props({ dispatch, state }));
    act(() => { byLabel("Undo (Ctrl+Z)")!.click(); });
    expect(dispatch).toHaveBeenCalledWith({ type: "undo" });
    act(() => { byLabel("Clear all")!.click(); });
    expect(dispatch).toHaveBeenCalledWith({ type: "clear" });
  });

  it("style controls appear for drawing tools and report changes", () => {
    const onStyle = vi.fn(), onBlurMode = vi.fn();
    render(props({ onStyle, onBlurMode, tool: "rect" }));
    act(() => { byLabel("Color #22c55e")!.click(); });
    expect(onStyle).toHaveBeenCalledWith({ color: "#22c55e" });
    const width = container.querySelector<HTMLInputElement>('input[aria-label="Width"]')!;
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(width, "9"); width.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(onStyle).toHaveBeenCalledWith({ width: 9 });
    expect(container.textContent).toContain("Fill");
    render(props({ onStyle, onBlurMode, tool: "blur" }));
    expect(container.textContent).toContain("Solid black");
    render(props({ tool: "pointer" }));
    expect(container.querySelector('input[aria-label="Width"]')).toBeNull();
  });

  it("copy, save, add to chat and done call back; image actions need a drawing tool", () => {
    const p = props();
    render(p);
    act(() => { text("Copy").click(); text("Save").click(); text("Add to chat").click(); text("Done").click(); });
    expect(p.onCopy).toHaveBeenCalled(); expect(p.onSave).toHaveBeenCalled(); expect(p.onAddToChat).toHaveBeenCalled(); expect(p.onDone).toHaveBeenCalled();
    render(props({ tool: "pointer" }));
    expect(text("Add to chat").disabled).toBe(true);
    expect(text("Done").disabled).toBe(false);
  });

  it("the stamp tool opens a palette and reports the chosen glyph", () => {
    const onStamp = vi.fn();
    render(props({ tool: "stamp", onStamp }));
    act(() => { byLabel("Stamp (S)")!.click(); });
    const options = container.querySelectorAll('[role="option"]');
    expect(options.length).toBeGreaterThanOrEqual(20);
    act(() => { (options[2] as HTMLButtonElement).click(); });
    expect(onStamp).toHaveBeenCalledWith("⚠");
  });
});

describe("shortcutTool", () => {
  const key = (k: string, extra: Partial<KeyboardEvent> = {}, target: EventTarget | null = document.body) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, target, ...extra }) as Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "target">;
  it("maps single letters to tools and ignores modified keys and text fields", () => {
    expect(shortcutTool(key("p"))).toBe("pen");
    expect(shortcutTool(key("V"))).toBe("pointer");
    expect(shortcutTool(key("h"))).toBe("highlighter");
    expect(shortcutTool(key("z", { ctrlKey: true }))).toBeUndefined();
    expect(shortcutTool(key("q"))).toBeUndefined();
    expect(shortcutTool(key("p", {}, document.createElement("input")))).toBeUndefined();
    expect(shortcutTool(key("p", {}, document.createElement("textarea")))).toBeUndefined();
  });
});
