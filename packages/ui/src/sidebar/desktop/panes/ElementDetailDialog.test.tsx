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
import { ElementDetailDialog, filterStyle } from "./ElementDetailDialog";
import { BrowserBridge } from "../shell/BrowserBridge";
import { openElementDetail } from "../elementEvents";
import type { BrowserElementData } from "../../../shared/desktopApi";

const payload: BrowserElementData = {
  id: "el_ab12cd34", tabId: "bv1x1", url: "http://localhost:3000/", title: "Demo", label: "button#save.primary", tag: "button",
  selectors: { css: "#save", xpath: "//*[@id=\"save\"]", text: "text=\"Save\"", role: { role: "button", name: "Save" } }, frames: [],
  outerHTML: "<button id=\"save\">Save</button>", outerHTMLTruncated: false, computedStyle: { color: "red", display: "block", "font-size": "12px" },
  attributes: { id: "save" }, box: { x: 1, y: 2, width: 30, height: 10 }, accessibility: { role: "button", name: "Save", states: ["disabled"] },
  parents: [{ tag: "div", selector: "div.row" }], text: "Save", pickedAt: 1,
};

let root: Root;
let container: HTMLDivElement;
const copyText = vi.fn(async () => undefined);
let stored: BrowserElementData | undefined;

beforeEach(() => {
  stored = payload;
  (window as unknown as { desktop: unknown }).desktop = { browser: { getElement: vi.fn(async () => stored), onEvent: vi.fn(() => () => undefined) }, system: { copyText } };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); delete (window as unknown as { desktop?: unknown }).desktop; vi.clearAllMocks(); });
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 10)); });

describe("filterStyle", () => {
  it("filters properties by name or value", () => {
    expect(filterStyle(payload.computedStyle, "").length).toBe(3);
    expect(filterStyle(payload.computedStyle, "FONT")).toEqual([["font-size", "12px"]]);
    expect(filterStyle(payload.computedStyle, "red")).toEqual([["color", "red"]]);
  });
});

describe("ElementDetailDialog", () => {
  it("is a modal dialog with every section, moves focus in and restores it on Escape", async () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener); opener.focus();
    const onClose = vi.fn();
    act(() => root.render(<ElementDetailDialog elementId={payload.id} onClose={onClose} />));
    await flush();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.contains(document.activeElement)).toBe(true);
    for (const heading of ["Summary", "Selectors", "HTML", "Computed CSS (3)", "Attributes", "Accessibility", "Parents", "Page and tab"]) expect(dialog.textContent).toContain(heading);
    expect(dialog.textContent).toContain("#save");
    expect(dialog.textContent).toContain("bv1x1");
    expect(dialog.querySelector(".dk-el-code")!.textContent).toBe(payload.outerHTML);
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(onClose).toHaveBeenCalled();
    act(() => root.unmount());
    root = createRoot(container);
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("filters the computed style table and copies a selector", async () => {
    act(() => root.render(<ElementDetailDialog elementId={payload.id} onClose={() => undefined} />));
    await flush();
    const search = document.querySelector<HTMLInputElement>('input[aria-label="Filter computed CSS"]')!;
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "display"); search.dispatchEvent(new Event("input", { bubbles: true })); });
    expect([...document.querySelectorAll(".dk-el-table th")].map(t => t.textContent)).not.toContain("color");
    expect(document.querySelector('.dk-el-table th[scope="row"]')!.textContent).toBe("display");
    await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="Copy css"]')!.click(); });
    expect(copyText).toHaveBeenCalledWith("#save");
  });

  it("explains a missing element and closes on a backdrop click", async () => {
    stored = undefined;
    const onClose = vi.fn();
    act(() => root.render(<ElementDetailDialog elementId="el_00000000" onClose={onClose} />));
    await flush();
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("no longer stored");
    const overlay = document.querySelector<HTMLElement>(".modal-overlay")!;
    act(() => { overlay.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); overlay.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(onClose).toHaveBeenCalled();
  });
});

describe("BrowserBridge", () => {
  it("opens the detail dialog when an element chip is clicked anywhere, and focuses its tab", async () => {
    const open = vi.fn();
    act(() => root.render(<BrowserBridge controller={{ open }} />));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    act(() => openElementDetail(payload.id));
    await flush();
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("button#save.primary");
    const focused = vi.fn();
    window.addEventListener("oc:browser-focus-tab", e => focused((e as CustomEvent).detail));
    await act(async () => { [...document.querySelectorAll("button")].find(b => b.textContent === "Focus tab")!.click(); await new Promise(r => setTimeout(r, 80)); });
    expect(open).toHaveBeenCalledWith("browser");
    expect(focused).toHaveBeenCalledWith({ tabId: "bv1x1" });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("opens the Browser pane when the agent starts browsing", () => {
    const open = vi.fn();
    let listener: ((event: { type: string }) => void) | undefined;
    (window as unknown as { desktop: { browser: { onEvent(l: (e: { type: string }) => void): () => void } } }).desktop.browser.onEvent = l => { listener = l; return () => undefined; };
    act(() => root.render(<BrowserBridge controller={{ open }} />));
    act(() => listener!({ type: "state" }));
    expect(open).not.toHaveBeenCalled();
    act(() => listener!({ type: "reveal" }));
    expect(open).toHaveBeenCalledWith("browser");
  });
});
