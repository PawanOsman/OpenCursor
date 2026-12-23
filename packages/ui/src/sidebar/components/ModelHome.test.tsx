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
import { customContextValue, matchesModelQuery, optionSummary, recentModelIds, rememberModel } from "./ModelHome";
import { setMotionPreference } from "../../shared/motionPreference";
import type { ModelDef, ModelOption } from "../types";

vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));
let root: Root, container: HTMLDivElement;
const onSelectModel = vi.fn(), onSaveModelOptions = vi.fn(), onResetModelOptions = vi.fn();
const props = { mode: "agent" as const, onMode: vi.fn(), models: [], modelList: [] as ModelDef[], selectedModel: "", onSelectModel, onSaveModelOptions, onResetModelOptions, isRunning: false, onSubmit: vi.fn(), onCancel: vi.fn(), onTabDraft: vi.fn() } as unknown as React.ComponentProps<typeof Composer>;
const effort: ModelOption = { key: "reasoning_effort", label: "Reasoning effort", type: "select", value: "default", values: ["default", "low", "high"] };
const context: ModelOption = { key: "max_context", label: "Context budget", type: "select", value: "128k", values: ["128k", "1m"], custom: { min: 4096, max: 1_000_000 } };
const thinking: ModelOption = { key: "thinking", label: "Thinking", type: "select", value: "adaptive", values: ["disabled", "adaptive"] };
const list: ModelDef[] = [
  { id: "gw::claude-opus-5-5", name: "Claude Opus 5.5", kind: "openai", providerId: "gw", providerName: "My Gateway", options: [thinking, { ...effort, value: "high" }, context] },
  { id: "gw::private-model", name: "private-model", kind: "openai", providerId: "gw", providerName: "My Gateway", options: [effort, context] },
  { id: "popular:openai::gpt-6", name: "GPT-6", kind: "openai", providerId: "popular:openai", providerName: "OpenAI", options: [] },
];

beforeEach(() => {
  setMotionPreference("reduced");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.clearAllMocks();
  localStorage.clear();
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); setMotionPreference("full"); vi.unstubAllGlobals(); });

const render = (extra: Partial<React.ComponentProps<typeof Composer>> = {}) => act(() => root.render(<Composer {...props} modelList={list} {...extra} />));
const trigger = () => container.querySelector<HTMLElement>('[aria-label="Choose model"]')!;
const open = () => act(() => { trigger().click(); });
const q = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(`.model-picker ${selector}`);
const click = (element: Element | null | undefined) => act(() => { (element as HTMLElement).click(); });
const row = (label: string) => [...document.querySelectorAll<HTMLElement>(".model-picker .mh-row")].find(item => item.querySelector(".mh-row-label")?.textContent === label)!;
function key(target: HTMLElement, name: string) {
  act(() => { target.focus(); target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })); });
}

describe("model picker home view", () => {
  it("opens on the current model with its settings as a few rows, not the model list", () => {
    render({ selectedModel: "gw::claude-opus-5-5" });
    open();
    expect(q(".mh-name")!.textContent).toBe("Claude Opus 5.5");
    expect(q(".mh-sub")!.textContent).toBe("My Gateway · claude-opus-5-5");
    expect([...document.querySelectorAll(".model-picker .mh-row-label")].map(item => item.textContent)).toEqual(["Thinking", "Reasoning effort", "Context size", "Change model", "Manage models"]);
    expect(row("Reasoning effort").querySelector(".mh-row-value")!.textContent).toBe("High");
    expect(row("Context size").querySelector(".mh-row-value")!.textContent).toBe("128K");
    expect(q('[aria-label="Search models"]')).toBeNull();
    expect(document.querySelectorAll('.model-picker [role="option"]').length).toBe(0);
  });

  it("changes reasoning effort from an inline list of choices and saves the whole option set", () => {
    render({ selectedModel: "gw::claude-opus-5-5" });
    open();
    click(row("Reasoning effort"));
    expect(row("Reasoning effort").getAttribute("aria-expanded")).toBe("true");
    const choices = [...document.querySelectorAll<HTMLElement>('.model-picker [role="radiogroup"][aria-label="Reasoning effort"] [role="radio"]')];
    expect(choices.map(item => [item.textContent, item.getAttribute("aria-checked")])).toEqual([["Default", "false"], ["Low", "false"], ["High", "true"]]);
    click(choices[1]);
    expect(onSaveModelOptions).toHaveBeenCalledWith("gw::claude-opus-5-5", [thinking, { ...effort, value: "low" }, context]);
    // The picker stays open: several settings can be changed in one visit.
    expect(document.querySelector(".model-picker")).not.toBeNull();
    // Only one group is open at a time.
    click(row("Context size"));
    expect(row("Reasoning effort").getAttribute("aria-expanded")).toBe("false");
  });

  it("offers the options of a model the catalog does not know, and a typed context size", () => {
    render({ selectedModel: "gw::private-model" });
    open();
    expect(q(".mh-sub")!.textContent).toBe("My Gateway");
    expect(row("Reasoning effort").querySelector(".mh-row-value")!.textContent).toBe("Default");
    click(row("Context size"));
    const input = q<HTMLInputElement>('[aria-label="Custom context size"]')!;
    const set = () => q<HTMLButtonElement>(".mh-custom-set")!;
    expect(set().disabled).toBe(true);
    const type = (value: string) => act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
    for (const bad of ["lots", "32", "2m"]) {
      type(bad);
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(set().disabled).toBe(true);
      expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toBe("Enter 4,096 to 1,000,000 tokens.");
    }
    // The size of a preset selects that preset; any other size is saved as its token count.
    type("1m");
    click(set());
    expect(onSaveModelOptions).toHaveBeenLastCalledWith("gw::private-model", [effort, { ...context, value: "1m" }]);
    type("350k");
    expect(input.getAttribute("aria-invalid")).toBeNull();
    click(set());
    expect(onSaveModelOptions).toHaveBeenLastCalledWith("gw::private-model", [effort, { ...context, value: "350000" }]);
  });

  it("lists a typed context size among the choices and only offers typing where the model takes it", () => {
    const typed: ModelDef = { ...list[1], options: [effort, { ...context, value: "350000" }] };
    const fixed: ModelDef = { ...list[2], id: "x::fixed", options: [{ ...context, custom: undefined }] };
    render({ modelList: [typed, fixed], selectedModel: typed.id });
    open();
    expect(row("Context size").querySelector(".mh-row-value")!.textContent).toBe("350K");
    click(row("Context size"));
    expect([...document.querySelectorAll('.model-picker [role="radiogroup"][aria-label="Context size"] [role="radio"]')].map(item => [item.textContent, item.getAttribute("aria-checked")])).toEqual([["128K", "false"], ["1M", "false"], ["350K", "true"]]);
    open();
    render({ modelList: [typed, fixed], selectedModel: fixed.id });
    open();
    click(row("Context size"));
    expect(q('[aria-label="Custom context size"]')).toBeNull();
  });

  it("switches thinking, resets, and reaches the model list through Change model and back", () => {
    render({ selectedModel: "gw::claude-opus-5-5" });
    open();
    click(q('[role="switch"][aria-label="Thinking"]'));
    expect(onSaveModelOptions).toHaveBeenLastCalledWith("gw::claude-opus-5-5", [{ ...thinking, value: "disabled" }, { ...effort, value: "high" }, context]);
    click(q('[aria-label="Reset Claude Opus 5.5 options"]'));
    expect(onResetModelOptions).toHaveBeenCalledWith("gw::claude-opus-5-5");
    click(q(".mp-change"));
    expect(q('[aria-label="Search models"]')).not.toBeNull();
    expect(document.querySelectorAll('.model-picker [role="option"]').length).toBe(3);
    click(q('[aria-label="Back to the current model"]'));
    expect(q(".mh-name")!.textContent).toBe("Claude Opus 5.5");
  });

  it("typing on the home view starts a search; picking a model remembers it for a one-click switch back", () => {
    render({ selectedModel: "gw::claude-opus-5-5" });
    open();
    key(row("Change model"), "g");
    expect(q<HTMLInputElement>('[aria-label="Search models"]')!.value).toBe("g");
    click([...document.querySelectorAll<HTMLElement>('.model-picker [role="option"]')].find(item => item.textContent?.includes("GPT-6")));
    expect(onSelectModel).toHaveBeenCalledWith("popular:openai::gpt-6");
    expect(recentModelIds()).toEqual(["popular:openai::gpt-6"]);
    // Still on the first model: the one just used is offered as a recent model.
    open();
    const recent = q<HTMLButtonElement>('[aria-label="Recent models"] button')!;
    expect(recent.textContent).toBe("GPT-6");
    click(recent);
    expect(onSelectModel).toHaveBeenLastCalledWith("popular:openai::gpt-6");
  });

  it("opens straight on the list when no model is selected or the stored one is unavailable", () => {
    render({ selectedModel: "" });
    open();
    expect(q('[aria-label="Search models"]')).not.toBeNull();
    expect(q(".mh-name")).toBeNull();
    open();
    render({ selectedModel: "popular:openai::gpt-6", modelUnavailable: "gone::model" });
    open();
    expect(q(".mh-name")).toBeNull();
    expect(q('[aria-label="Back to the current model"]')).toBeNull();
  });

  it("walks the rows with the arrow keys", () => {
    render({ selectedModel: "gw::private-model" });
    open();
    expect(document.activeElement).toBe(row("Reasoning effort"));
    key(row("Reasoning effort"), "ArrowDown");
    expect(document.activeElement).toBe(row("Context size"));
    key(row("Context size"), "ArrowUp");
    key(row("Reasoning effort"), "ArrowUp");
    expect(document.activeElement).toBe(row("Manage models"));
  });
});

it("shows thinking as always on for a model that cannot turn it off", () => {
  const always: ModelDef = { id: "a::always", name: "Always", kind: "anthropic", providerName: "P", options: [{ ...thinking, values: ["adaptive"] }, effort] };
  act(() => root.render(<Composer {...props} modelList={[always]} selectedModel="a::always" />));
  open();
  const note = q('[aria-label="Thinking: always on"]')!;
  expect(note.textContent).toBe("ThinkingAlways on");
  expect(note.getAttribute("tabindex")).toBeNull();
  expect(q('[role="switch"][aria-label="Thinking"]')).toBeNull();
  click(note);
  expect(onSaveModelOptions).not.toHaveBeenCalled();
});

describe("model picker helpers", () => {
  it("parses typed context sizes", () => {
    const open = { min: 4096 }, capped = { min: 4096, max: 1_000_000 };
    expect([customContextValue("350k", open), customContextValue(" 1.5M ", open), customContextValue("2,000,000", open), customContextValue("131072", capped)]).toEqual(["350000", "1500000", "2000000", "131072"]);
    expect(customContextValue("200000", capped, ["128k", "200k"])).toBe("200k");
    expect([customContextValue("", open), customContextValue("abc", open), customContextValue("500", open), customContextValue("-5k", open), customContextValue("2m", capped)]).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
  it("matches every search word against name and provider, or the typed text against the id", () => {
    expect(matchesModelQuery(list[0], "opus gateway")).toBe(true);
    expect(matchesModelQuery(list[0], "opus-5-5")).toBe(true);
    expect(matchesModelQuery(list[0], "opus openai")).toBe(false);
    expect(matchesModelQuery(list[2], "")).toBe(true);
  });
  it("summarises options without the default effort and keeps recent models short and unique", () => {
    expect(optionSummary([effort, context])).toBe("128K");
    expect(optionSummary([{ ...effort, value: "high" }, thinking])).toBe("High · Thinking");
    for (const id of ["a", "b", "a", "auto", "c", "d", "e", "f", "g"]) rememberModel(id);
    expect(recentModelIds()).toEqual(["g", "f", "e", "d", "c", "a"]);
  });
});
