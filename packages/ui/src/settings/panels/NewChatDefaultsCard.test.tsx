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
import { DEFAULT_APPROVAL, EMPTY_FEATURES, type FeatureConfig } from "../features";
import { NewChatDefaultsCard, approvalPresetOf, approvalPresetPatch, type NewChatDefaultsCardProps } from "./NewChatDefaultsCard";

vi.mock("@opencursor/host", () => ({ EventEmitter: class { event = () => ({ dispose() {} }); fire() {} } }));

let root: Root, container: HTMLDivElement;
const features = (over: Partial<FeatureConfig> = {}): FeatureConfig => ({ ...structuredClone(EMPTY_FEATURES), ...over });
const props = (over: Partial<NewChatDefaultsCardProps> = {}): NewChatDefaultsCardProps => ({
  features: features(), setFeatures: vi.fn(), model: "api::m", models: [], onModel: vi.fn(), builtinPersonas: [{ id: "default", name: "Default", description: "", prompt: "" }, { id: "developer", name: "Developer", description: "", prompt: "" }],
  computer: true, onOpenSection: vi.fn(), ...over,
});
const mount = (p: NewChatDefaultsCardProps) => act(() => root.render(<NewChatDefaultsCard {...p} />));
const text = () => container.textContent ?? "";
const button = (label: string) => [...container.querySelectorAll<HTMLElement>("button")].find((el) => el.textContent?.includes(label));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe("approval preset helpers", () => {
  it("derive the preset from the six agent rules: uniform and pattern-free, else custom", () => {
    expect(approvalPresetOf(DEFAULT_APPROVAL)).toBe("ask");
    expect(approvalPresetOf({ ...DEFAULT_APPROVAL, shell: { mode: "ask", allowlist: ["git status"], denylist: [] } })).toBe("custom");
    expect(approvalPresetOf({ ...DEFAULT_APPROVAL, shell: { mode: "allow", allowlist: [], denylist: [] } })).toBe("custom");
    const all = Object.fromEntries(Object.entries(DEFAULT_APPROVAL).map(([k, v]) => [k, { ...v, mode: "allow" }])) as typeof DEFAULT_APPROVAL;
    expect(approvalPresetOf(all)).toBe("allow");
  });
  it("picking a preset flattens the modes, keeps patterns and the computer rule, and remembers a mixed policy", () => {
    const mixed = structuredClone(DEFAULT_APPROVAL);
    mixed.shell = { mode: "allow", allowlist: ["git status"], denylist: [] };
    const patch = approvalPresetPatch(features({ approvalPolicy: mixed }), "review");
    expect(patch.approvalPolicy!.edits.mode).toBe("review");
    expect(patch.approvalPolicy!.shell.allowlist).toEqual(["git status"]);
    expect(patch.approvalPolicy!.computer).toEqual(mixed.computer);
    expect(patch.newChat?.customModes?.shell).toBe("allow");
    expect(approvalPresetPatch(features(), "review").newChat).toBeUndefined();
  });
});

describe("Defaults for new chats card", () => {
  it("is labelled and shows the Settings values", () => {
    mount(props({ features: features({ newChat: { mode: "plan" }, activePersonaId: "developer", activeTeamIds: ["t1", "t2"] }) }));
    expect(text()).toContain("Defaults for new chats");
    expect(text()).toContain("saved here");
    expect(container.querySelector<HTMLElement>("[aria-label=\"Default mode\"]")?.textContent).toContain("Plan");
    expect(container.querySelector<HTMLElement>("[aria-label=\"Default persona\"]")?.textContent).toContain("Developer");
    expect(container.querySelector<HTMLElement>("[aria-label=\"Default approval\"]")?.textContent).toContain("Ask for approval");
    expect(text()).toContain("2 teams selected");
  });

  it("the Computer use row writes the new-chat flag, never the master switch, and is disabled while the master is off", () => {
    const setFeatures = vi.fn();
    const base = features();
    mount(props({ setFeatures, features: { ...base, computerUse: { ...base.computerUse, enabled: true }, newChat: { mode: "agent" } } }));
    act(() => container.querySelector<HTMLInputElement>("input[role=\"switch\"]")!.click());
    expect(setFeatures).toHaveBeenCalledWith({ newChat: { mode: "agent", computerEnabled: false } });
    act(() => root.unmount());
    root = createRoot(container);
    mount(props({ features: { ...base, computerUse: { ...base.computerUse, enabled: false } } }));
    expect(container.querySelector<HTMLInputElement>("input[role=\"switch\"]")!.disabled).toBe(true);
    expect(text()).toContain("switched off in Settings");
  });

  it("hides the Computer use row off the desktop", () => {
    mount(props({ computer: false }));
    expect(text()).not.toContain("Computer use for new chats");
  });

  it("the links open the pages that own the rest", () => {
    const onOpenSection = vi.fn();
    mount(props({ onOpenSection }));
    act(() => button("Edit rules")!.click());
    act(() => button("Subagents")!.click());
    act(() => button("Models")!.click());
    act(() => button("Computer use settings")!.click());
    act(() => button("Personas")!.click());
    expect(onOpenSection.mock.calls.map(([section]) => section)).toEqual(["behavior", "subagents", "models", "computer", "personas"]);
  });

  it("the default model picker emits the row's scoped id and shows the stored one as the only active row", () => {
    const onModel = vi.fn();
    const models = [
      { id: "gpt-6", name: "GPT-6", kind: "openai" as const, providerId: "popular:openai", providerName: "OpenAI", scopedId: "popular:openai::gpt-6" },
      { id: "gpt-6", name: "GPT-6", kind: "codex" as const, providerId: "oauth:codex", providerName: "OpenAI Codex", scopedId: "__oauth__:codex::gpt-6" },
    ];
    mount(props({ onModel, models, model: "__oauth__:codex::gpt-6" }));
    act(() => container.querySelector<HTMLButtonElement>(".msel-trigger")!.click());
    const rows = [...document.querySelectorAll<HTMLElement>('.msel-item[role="option"]')];
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.getAttribute("aria-selected"))).toEqual(["false", "true"]);
    act(() => rows[0].click());
    expect(onModel).toHaveBeenCalledWith("popular:openai::gpt-6");
  });
});
