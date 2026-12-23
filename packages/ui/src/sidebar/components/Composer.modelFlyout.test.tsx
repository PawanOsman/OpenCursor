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
import { Composer } from "./Composer";
import { shouldGroupProviders } from "./ModelProviderFlyout";
import { setMotionPreference } from "../../shared/motionPreference";
import type { ModelDef } from "../types";

vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));
let root: Root, container: HTMLDivElement;
const onSelectModel = vi.fn();
const base = { mode: "agent" as const, onMode: vi.fn(), models: [], selectedModel: "p0-m1", onSelectModel, onSaveModelOptions: vi.fn(), onResetModelOptions: vi.fn(), isRunning: false, onSubmit: vi.fn(), onCancel: vi.fn(), onTabDraft: vi.fn() };
const PROVIDERS = ["Anthropic", "OpenAI", "Google", "Mistral"];
const modelList: ModelDef[] = PROVIDERS.flatMap((providerName, p) => [0, 1, 2, 3].map(m => ({ id: `p${p}-m${m}`, name: `${providerName} model ${m}`, providerName, kind: "openai" as const, options: [] })));

beforeEach(() => {
  setMotionPreference("reduced");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  (window as unknown as { desktop: unknown }).desktop = {};
  vi.clearAllMocks();
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); setMotionPreference("full"); vi.useRealTimers(); delete (window as unknown as { desktop?: unknown }).desktop; vi.unstubAllGlobals(); });

const trigger = () => container.querySelector<HTMLElement>('[aria-label="Choose model"]')!;
// The picker opens on the current model when there is one; these tests are about the model list behind "Change model".
const open = () => { act(() => { trigger().click(); }); const change = document.querySelector<HTMLElement>(".model-picker .mp-change"); if (change) act(() => { change.click(); }); };
const providerRows = () => [...document.querySelectorAll<HTMLElement>(".mp-provider")];
const flyout = () => document.querySelector<HTMLElement>(".model-flyout");
const key = (target: Element, name: string) => { const e = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }); act(() => { (target as HTMLElement).focus(); target.dispatchEvent(e); }); return e; };
const render = (extra: object = {}) => act(() => root.render(<Composer {...base} modelList={modelList} {...extra} />));
const flatModels = () => document.querySelectorAll(".model-picker .model-item[aria-label^='Select']").length;

describe("model picker provider flyouts (desktop)", () => {
  it("groups many models into provider rows instead of one long list", () => {
    render(); open();
    expect(providerRows().map(row => row.dataset.provider)).toEqual(PROVIDERS);
    expect(flatModels()).toBe(0);
    expect(providerRows()[0].getAttribute("aria-haspopup")).toBe("true");
    expect(providerRows()[0].textContent).toContain("Anthropic model 1");
  });

  it("click opens the provider's models as a flyout; picking one selects it and closes everything", () => {
    render(); open();
    act(() => providerRows()[1].click());
    expect(flyout()).not.toBeNull();
    expect(providerRows()[1].getAttribute("aria-expanded")).toBe("true");
    expect(flyout()!.querySelectorAll(".model-item").length).toBe(4);
    act(() => flyout()!.querySelector<HTMLElement>("[aria-label='Select OpenAI model 2']")!.click());
    expect(onSelectModel).toHaveBeenCalledWith("p1-m2");
    expect(document.querySelector(".model-picker")).toBeNull();
    expect(flyout()).toBeNull();
  });

  it("hover opens after a short delay and switches providers", () => {
    vi.useFakeTimers();
    render(); open();
    act(() => { providerRows()[2].dispatchEvent(new MouseEvent("pointerover", { bubbles: true })); });
    expect(flyout()).toBeNull();
    act(() => { vi.advanceTimersByTime(150); });
    expect(flyout()!.textContent).toContain("Google model 0");
    act(() => { providerRows()[3].dispatchEvent(new MouseEvent("pointerover", { bubbles: true })); vi.advanceTimersByTime(150); });
    expect(flyout()!.textContent).toContain("Mistral model 0");
    expect(flyout()!.textContent).not.toContain("Google model 0");
  });

  it("keyboard: Right opens and focuses the first model, arrows wrap, Left and Escape close one level", () => {
    render(); open();
    const row = providerRows()[0];
    key(row, "ArrowRight");
    expect(flyout()).not.toBeNull();
    const rows = [...flyout()!.querySelectorAll<HTMLElement>(".model-item")];
    expect(document.activeElement).toBe(rows[0]);
    key(rows[0], "ArrowDown");
    expect(document.activeElement).toBe(rows[1]);
    key(rows[1], "ArrowUp"); key(rows[0], "ArrowUp");
    expect(document.activeElement).toBe(rows[3]);
    key(rows[3], "ArrowLeft");
    expect(flyout()).toBeNull();
    expect(document.activeElement).toBe(row);
    key(row, "Enter");
    expect(flyout()).not.toBeNull();
    const esc = key(document.activeElement!, "Escape");
    expect(esc.defaultPrevented).toBe(true);
    expect(flyout()).toBeNull();
    expect(document.querySelector(".model-picker")).not.toBeNull();
    expect(document.activeElement).toBe(row);
    key(row, "Escape");
    expect(document.querySelector(".model-picker")).toBeNull();
  });

  it("Escape on a focused provider row closes only the flyout; a second Escape closes the picker", () => {
    render(); open();
    act(() => providerRows()[0].click());
    expect(flyout()).not.toBeNull();
    const esc = key(providerRows()[0], "Escape");
    expect(esc.defaultPrevented).toBe(true);
    expect(flyout()).toBeNull();
    expect(document.querySelector(".model-picker")).not.toBeNull();
  });

  it("leaving the provider row for elsewhere closes the flyout after a delay; re-entering the flyout keeps it", () => {
    vi.useFakeTimers();
    render(); open();
    act(() => providerRows()[0].click());
    act(() => { providerRows()[0].dispatchEvent(new MouseEvent("pointerout", { bubbles: true })); });
    act(() => { flyout()!.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })); vi.advanceTimersByTime(400); });
    expect(flyout()).not.toBeNull();
    act(() => { flyout()!.dispatchEvent(new MouseEvent("pointerout", { bubbles: true })); vi.advanceTimersByTime(400); });
    expect(flyout()).toBeNull();
    expect(document.querySelector(".model-picker")).not.toBeNull();
  });

  it("the flyout has group semantics with model buttons, and re-places on scroll", () => {
    render(); open();
    act(() => providerRows()[0].click());
    expect(flyout()!.getAttribute("role")).toBe("group");
    const spy = vi.spyOn(providerRows()[0], "getBoundingClientRect");
    const before = spy.mock.calls.length;
    act(() => { window.dispatchEvent(new Event("scroll")); });
    expect(spy.mock.calls.length).toBeGreaterThan(before);
  });

  it("searching flattens to the grouped list so every model stays reachable", () => {
    render(); open();
    act(() => providerRows()[0].click());
    const input = document.querySelector<HTMLInputElement>("[placeholder='Search models']")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "model 3");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(providerRows()).toHaveLength(0);
    expect(flyout()).toBeNull();
    expect(flatModels()).toBe(4);
  });

  it("stays flat without the desktop API (VS Code webview), for few models, and on narrow or touch screens", () => {
    delete (window as unknown as { desktop?: unknown }).desktop;
    render(); open();
    expect(providerRows()).toHaveLength(0);
    expect(flatModels()).toBe(16);
    act(() => root.unmount()); root = createRoot(container);
    (window as unknown as { desktop: unknown }).desktop = {};
    render({ modelList: modelList.slice(0, 8) }); open();
    expect(providerRows()).toHaveLength(0);
    act(() => root.unmount()); root = createRoot(container);
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} }));
    render(); open();
    expect(providerRows()).toHaveLength(0);
  });
});

describe("shouldGroupProviders", () => {
  const ok = { desktop: true, query: "", providers: 3, models: 13, roomy: true };
  it("needs desktop, a roomy pointer, an empty query, at least 3 providers and more than 12 models", () => {
    expect(shouldGroupProviders(ok)).toBe(true);
    expect(shouldGroupProviders({ ...ok, desktop: false })).toBe(false);
    expect(shouldGroupProviders({ ...ok, roomy: false })).toBe(false);
    expect(shouldGroupProviders({ ...ok, query: " x" })).toBe(false);
    expect(shouldGroupProviders({ ...ok, providers: 2 })).toBe(false);
    expect(shouldGroupProviders({ ...ok, models: 12 })).toBe(false);
  });
});
