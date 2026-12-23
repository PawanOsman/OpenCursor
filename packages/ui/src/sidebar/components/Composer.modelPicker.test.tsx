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
import { setMotionPreference } from "../../shared/motionPreference";
import type { ModelDef, ModelsStatus } from "../types";
import { vscode } from "../../shared/vscode";

vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));
let root: Root, container: HTMLDivElement;
const onSelectModel = vi.fn();
const props = { mode: "agent" as const, onMode: vi.fn(), models: [], modelList: [] as ModelDef[], selectedModel: "", onSelectModel, onSaveModelOptions: vi.fn(), onResetModelOptions: vi.fn(), isRunning: false, onSubmit: vi.fn(), onCancel: vi.fn(), onTabDraft: vi.fn() };
const effort = [{ key: "effort", label: "Effort", type: "select" as const, value: "low", values: ["low", "high"] }];
const list: ModelDef[] = [
  { id: "popular:openai::gpt-6", name: "GPT-6", kind: "openai", providerId: "popular:openai", providerName: "OpenAI", options: effort },
  { id: "custom-a::gpt-6", name: "GPT-6 (gateway A)", kind: "openai", providerId: "custom-a", providerName: "Gateway", options: [] },
  { id: "custom-b::gpt-6", name: "GPT-6 (gateway B)", kind: "openai", providerId: "custom-b", providerName: "Gateway", options: [] },
];

beforeEach(() => {
  setMotionPreference("reduced");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.clearAllMocks();
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); setMotionPreference("full"); vi.unstubAllGlobals(); });

const render = (extra: Partial<React.ComponentProps<typeof Composer>> = {}) => act(() => root.render(<Composer {...props} {...extra} />));
const trigger = () => container.querySelector<HTMLElement>('[aria-label="Choose model"]')!;
// The picker opens on the current model when there is one; these tests are about the model list behind "Change model".
const open = () => { act(() => { trigger().click(); }); const change = document.querySelector<HTMLElement>(".model-picker .mp-change"); if (change) act(() => { change.click(); }); };
const picker = () => document.querySelector<HTMLElement>(".model-picker");
const options = () => [...document.querySelectorAll<HTMLElement>('.model-picker [role="option"]')];
const search = () => document.querySelector<HTMLInputElement>('[aria-label="Search models"]')!;
const posted = () => vi.mocked(vscode.postMessage).mock.calls.map(([message]) => message);
function key(target: HTMLElement, name: string) {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
  act(() => { target.focus(); target.dispatchEvent(event); });
  return event;
}
function type(value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search(), value);
    search().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("composer model picker states", () => {
  it("never lists raw ids when the model list is empty and says no models are enabled", () => {
    render({ models: ["raw-id-one", "raw-id-two"] as never[] });
    open();
    expect(picker()!.textContent).not.toContain("raw-id-one");
    expect(options()).toHaveLength(0);
    expect(picker()!.textContent).toContain("No models enabled");
    expect(picker()!.textContent).not.toContain("No matches");
    const add = [...picker()!.querySelectorAll<HTMLElement>(".add-models")][0];
    act(() => add.click());
    expect(posted()).toContainEqual({ type: "openSettings", section: "models" });
  });

  it("shows loading while the host refreshes an empty list, and No matches only for a typed query", () => {
    render({ modelsStatus: { refreshing: true, sources: [] } });
    open();
    expect(picker()!.textContent).toContain("Loading models…");
    render({ modelList: list });
    type("nothing-like-this");
    expect(picker()!.textContent).toContain("No matches");
    expect(picker()!.textContent).not.toContain("No models enabled");
  });

  it("notes stale or failed sources with a Retry that forces a refresh and spins while refreshing", () => {
    const status: ModelsStatus = { refreshing: false, sources: [
      { scope: "popular:openai", providerId: "popular:openai", providerName: "OpenAI", status: "stale", error: "HTTP 503" },
    ] };
    render({ modelList: list, modelsStatus: status });
    open();
    const notice = picker()!.querySelector<HTMLElement>(".mp-notice")!;
    expect(notice.textContent).toContain("OpenAI");
    act(() => notice.querySelector<HTMLButtonElement>("button")!.click());
    expect(posted()).toContainEqual({ type: "fetchModels", force: true });
    render({ modelList: list, modelsStatus: { ...status, refreshing: true } });
    const retry = picker()!.querySelector<HTMLButtonElement>(".mp-notice button")!;
    expect(retry.disabled).toBe(true);
    expect(retry.querySelector(".spinner")).not.toBeNull();
    render({ modelList: list, modelsStatus: { refreshing: false, sources: [{ ...status.sources[0], status: "ok" }] } });
    expect(picker()!.querySelector(".mp-notice")).toBeNull();
  });
});

describe("composer model picker labels", () => {
  it("shows a readable name for an unknown selected id instead of the scoped id or 'no model'", () => {
    render({ modelList: list, selectedModel: "__oauth__:codex::gpt-7-preview" });
    expect(trigger().textContent).toContain("gpt-7-preview");
    expect(trigger().textContent).not.toContain("__oauth__");
    render({ modelList: list, selectedModel: "" });
    expect(trigger().textContent).not.toContain("no model");
  });

  it("marks an unavailable session model and explains the fallback", () => {
    render({ modelList: list, selectedModel: "popular:openai::gpt-6", modelUnavailable: "popular:openai::gpt-4-retired" });
    expect(trigger().textContent).toContain("gpt-4-retired (unavailable)");
    expect(trigger().classList.contains("unavailable")).toBe(true);
    expect(trigger().title).toBe("gpt-4-retired is no longer available — using GPT-6. Pick a model.");
  });
});

describe("composer model picker structure and keyboard", () => {
  it("groups by provider id so providers with the same name stay apart", () => {
    render({ modelList: list });
    open();
    const groups = [...document.querySelectorAll<HTMLElement>('.model-picker [role="listbox"] > [role="group"]')];
    expect(groups.map(group => group.getAttribute("aria-label"))).toEqual(["OpenAI", "Gateway", "Gateway"]);
    expect(groups[1].textContent).toContain("gateway A");
    expect(groups[1].textContent).not.toContain("gateway B");
  });

  it("exposes listbox semantics and keeps row actions outside the options", () => {
    render({ modelList: list, selectedModel: "custom-a::gpt-6" });
    expect(trigger().getAttribute("aria-haspopup")).toBe("listbox");
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    open();
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(picker()!.getAttribute("role")).toBe("dialog");
    expect(picker()!.getAttribute("aria-label")).toBeTruthy();
    expect(document.querySelector('.model-picker [role="listbox"]')).not.toBeNull();
    expect(options().filter(option => option.getAttribute("aria-selected") === "true").map(option => option.textContent)).toEqual(["GPT-6 (gateway A)"]);
    for (const option of options()) expect(option.querySelector("button")).toBeNull();
    const edit = document.querySelector<HTMLButtonElement>('[title="Edit options"]')!;
    expect(edit.closest('[role="option"]')).toBeNull();
    act(() => document.querySelector<HTMLButtonElement>('[title="Reset options"]')!.click());
    expect(props.onResetModelOptions).toHaveBeenCalledWith("popular:openai::gpt-6");
    expect(onSelectModel).not.toHaveBeenCalled();
  });

  it("moves between rows with the arrow keys, picks with Enter and closes with Escape", () => {
    render({ modelList: list });
    open();
    key(search(), "ArrowDown");
    expect(document.activeElement).toBe(options()[0]);
    key(options()[0], "ArrowDown");
    expect(document.activeElement).toBe(options()[1]);
    key(options()[1], "ArrowUp");
    key(options()[0], "ArrowUp");
    expect(document.activeElement).toBe(document.querySelector(".add-models"));
    key(search(), "ArrowUp");
    key(document.activeElement as HTMLElement, "Escape");
    expect(picker()).toBeNull();
    open();
    key(search(), "ArrowDown");
    key(document.activeElement as HTMLElement, "ArrowDown");
    key(document.activeElement as HTMLElement, "Enter");
    expect(onSelectModel).toHaveBeenCalledWith("custom-a::gpt-6");
    expect(picker()).toBeNull();
  });
});
