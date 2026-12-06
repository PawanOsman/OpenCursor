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
import { agentRulesOf, type AgentRules } from "@opencursor/core/shared/sessionSettings";
import { COMPUTER_ACTIONS } from "@opencursor/core/agent/computer/types";
import { ApprovalPicker } from "./ApprovalPicker";
import { vscode } from "../../shared/vscode";
import { setMotionPreference } from "../../shared/motionPreference";
import { policy as basePolicy, view } from "../sessionViewFixtures";

vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));
let root: Root, container: HTMLDivElement;
const set = vi.fn();
const trigger = () => container.querySelector("button")!;
const items = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
const dialogEl = () => document.querySelector<HTMLElement>('[role="dialog"]');
const click = (el: Element | null | undefined) => { expect(el).toBeTruthy(); act(() => (el as HTMLElement).click()); };
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);
const byLabel = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const choose = (selectLabel: string, option: string) => {
  click(byLabel(selectLabel));
  click([...document.querySelectorAll('[role="option"]')].find((item) => item.textContent === option));
};
const ruleSet = (): AgentRules => agentRulesOf(basePolicy);
const globalRules = (): AgentRules => { const r = ruleSet(); r.shell = { mode: "review", allowlist: ["git status"], denylist: [] }; return r; };

function mountAgent(started = false, rules: AgentRules = globalRules()) {
  const v = view({ started });
  act(() => root.render(<ApprovalPicker policy={basePolicy} agentPreset="ask" computer={v.computer} onSessionSetting={set} agentRules={rules} agentGlobalRules={globalRules()} started={started} />));
}
function mountComputer(started = false, over: Parameters<typeof view>[1] = {}) {
  const v = view({ started }, { enabled: true, effective: true, ...over });
  act(() => root.render(<ApprovalPicker policy={basePolicy} agentPreset="ask" computer={v.computer} onSessionSetting={set} agentRules={ruleSet()} agentGlobalRules={ruleSet()} started={started} />));
}

beforeEach(() => {
  setMotionPreference("reduced");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks(); container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); setMotionPreference("full"); vi.unstubAllGlobals(); });

it("agent Custom opens an in-window modal with the Settings rules editor instead of the Settings page", () => {
  const open = vi.spyOn(window, "open");
  mountAgent();
  click(trigger());
  click(items()[3]);
  const dialog = dialogEl()!;
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(dialog.textContent).toContain("Custom approval rules");
  expect(dialog.parentElement?.className).toContain("modal-overlay");
  for (const label of ["Terminal Commands", "File Edits", "File Deletes", "MCP Tools", "Web Access", "Outside Workspace"]) expect(dialog.textContent).toContain(label);
  expect(vscode.postMessage).not.toHaveBeenCalled();
  expect(set).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(document.querySelector(".approval-menu")).toBeNull();
  open.mockRestore();
});

it("states whether the rules also become the default for new sessions", () => {
  mountAgent(false);
  click(trigger()); click(items()[3]);
  expect(dialogEl()!.textContent).toMatch(/also become the default for the sessions you start after it/);
  click(button("Cancel"));
  mountAgent(true);
  click(trigger()); click(items()[3]);
  expect(dialogEl()!.textContent).toMatch(/Applies to this session only/);
});

it("starts from the rules in force, saves edits as one patch, and closes", () => {
  mountAgent();
  click(trigger()); click(items()[3]);
  choose("Terminal Commands approval", "Deny");
  click(button("Save"));
  expect(dialogEl()).toBeNull();
  expect(set).toHaveBeenCalledTimes(1);
  const patch = set.mock.calls[0][0];
  expect(patch.agentApproval).toBe("custom");
  expect(patch.agentRules.shell).toEqual({ mode: "deny", allowlist: ["git status"], denylist: [] });
  expect(patch.agentRules.edits.mode).toBe("ask");
  expect(document.activeElement).toBe(trigger());
});

it("adds allow/deny patterns in the dialog and 'Reset to global defaults' restores the template without saving", () => {
  mountAgent(true, ruleSet());
  click(trigger()); click(items()[3]);
  expect(button("Reset to global defaults")!.disabled).toBe(false);
  click(button("Reset to global defaults"));
  // the draft now equals the global rules: expand the shell card and see the global allow entry
  click(button("Reset to global defaults") ? document.querySelector(".fc-head") : null);
  expect(dialogEl()!.textContent).toContain("git status");
  expect(button("Reset to global defaults")!.disabled).toBe(true);
  expect(set).not.toHaveBeenCalled();
  const input = document.querySelector<HTMLInputElement>('.fc-body input[type="text"]')!;
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "pnpm *"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  click(input.parentElement!.querySelector("button"));
  click(button("Save"));
  expect(set.mock.calls[0][0].agentRules.shell.allowlist).toEqual(["git status", "pnpm *"]);
});

it("Escape and a backdrop click cancel without saving and return focus to the chip", () => {
  mountAgent();
  click(trigger()); click(items()[3]);
  act(() => { dialogEl()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  expect(dialogEl()).toBeNull();
  expect(set).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(trigger());
  click(trigger()); click(items()[3]);
  const overlay = document.querySelector<HTMLElement>(".modal-overlay")!;
  act(() => { overlay.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); overlay.click(); });
  expect(dialogEl()).toBeNull();
  expect(set).not.toHaveBeenCalled();
});

it("a click inside the card never closes it, and a drag that ends on the backdrop does not either", () => {
  mountAgent();
  click(trigger()); click(items()[3]);
  click(dialogEl()!.querySelector(".modal-title"));
  expect(dialogEl()).toBeTruthy();
  const overlay = document.querySelector<HTMLElement>(".modal-overlay")!;
  act(() => { dialogEl()!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); overlay.click(); });
  expect(dialogEl()).toBeTruthy();
});

it("traps Tab inside the dialog", () => {
  mountAgent();
  click(trigger()); click(items()[3]);
  const save = button("Save")!;
  save.focus();
  const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  act(() => { document.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
  expect(dialogEl()!.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).not.toBe(save);
});

it("computer Custom opens the full Computer use rules editor: all 24 actions, lists, toggles, limits", () => {
  mountComputer();
  click(trigger());
  const custom = items().find((i) => i.textContent?.startsWith("Custom") && i.closest('[role="group"]')?.textContent?.includes("Computer use"));
  expect(custom?.textContent).toContain("Use per-action permissions and app lists");
  click(custom);
  const dialog = dialogEl()!;
  expect(dialog.textContent).toContain("Custom Computer use rules");
  expect(dialog.querySelectorAll('[aria-label$=" permission"]')).toHaveLength(COMPUTER_ACTIONS.length);
  expect(COMPUTER_ACTIONS).toHaveLength(24);
  for (const label of ["Allowed apps", "Denied apps", "Protected sensitive apps", "Approval mode", "Actions per run", "Block password fields"]) expect(dialog.textContent).toContain(label);
  // host-global settings are not shown
  for (const label of ["Emergency stop shortcut", "Screenshot folder", "Keep an audit log", "Show the on-screen indicator"]) expect(dialog.textContent).not.toContain(label);
  expect(dialog.textContent).toContain("Full access is a separate choice");
  expect(set).not.toHaveBeenCalled();
});

it("saves edited per-action permissions, app lists, toggles and limits for this session", () => {
  mountComputer(true);
  click(trigger());
  click(items().find((i) => i.querySelector(".approval-menu-label")?.textContent === "Custom" && i.closest('[role="group"]')?.textContent?.includes("Computer use")));
  choose("Left click permission", "Ask");
  choose("Type text permission", "Deny");
  choose("Approval mode", "Automatic");
  const addTo = (label: string, value: string) => {
    const input = byLabel(`Add to ${label}`) as HTMLInputElement;
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
    click(input.parentElement!.querySelector("button"));
  };
  addTo("Allowed apps", "notepad");
  const limit = byLabel("Actions per run") as HTMLInputElement;
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(limit, "7"); limit.dispatchEvent(new Event("input", { bubbles: true })); });
  act(() => { limit.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  click(byLabel("Block system launchers"));
  click(button("Save"));
  const patch = set.mock.calls[0][0];
  expect(patch.computerApproval).toBe("custom");
  expect(patch.computerCustom).toMatchObject({ approval: "auto", allowedApps: ["notepad"], maxActionsPerRun: 7, blockLaunchers: false });
  expect(patch.computerCustom.permissions).toMatchObject({ left_click: "ask", type: "deny", screenshot: "allow" });
  expect(Object.keys(patch.computerCustom.permissions)).toHaveLength(24);
  expect(dialogEl()).toBeNull();
});

it("computer Custom: reset restores the global values in the draft and Cancel stores nothing", () => {
  const v = view({ started: true }, { enabled: true, effective: true });
  const changed = { ...v.computer.custom, maxActionsPerRun: 9, allowedApps: ["calc"] };
  act(() => root.render(<ApprovalPicker policy={basePolicy} agentPreset="ask" computer={{ ...v.computer, approval: "custom", custom: changed, customised: true }} onSessionSetting={set} agentRules={ruleSet()} agentGlobalRules={ruleSet()} started />));
  click(trigger());
  click(items().find((i) => i.getAttribute("aria-checked") === "true" && i.closest('[role="group"]')?.textContent?.includes("Computer use")));
  expect((byLabel("Actions per run") as HTMLInputElement).value).toBe("9");
  click(button("Reset to global defaults"));
  expect((byLabel("Actions per run") as HTMLInputElement).value).toBe(String(v.computer.globalCustom.maxActionsPerRun));
  expect(dialogEl()!.textContent).not.toContain("calc");
  click(button("Cancel"));
  expect(set).not.toHaveBeenCalled();
  expect(dialogEl()).toBeNull();
});

it("Full access stays a separate choice with its own confirmation, the Custom dialog never sets it", () => {
  mountComputer();
  click(trigger());
  click(items().find((i) => i.querySelector(".approval-menu-label")?.textContent === "Custom" && i.closest('[role="group"]')?.textContent?.includes("Computer use")));
  expect(button("Full access")).toBeUndefined();
  expect([...dialogEl()!.querySelectorAll('[role="option"]')].some((o) => /Full access/.test(o.textContent ?? ""))).toBe(false);
});

it("saving the agent rules unchanged asks to follow the global rules", () => {
  mountAgent(true, globalRules());
  click(trigger()); click(items()[3]);
  click(button("Save"));
  expect(set.mock.calls[0][0]).toEqual({ agentApproval: "custom", agentRulesFollowGlobal: true });
});

it("a rule card header is keyboard operable and pattern chips are labelled", () => {
  mountAgent(true, ruleSet());
  click(trigger()); click(items()[3]);
  const head = document.querySelector<HTMLElement>(".fc-head")!;
  expect(head.getAttribute("role")).toBe("button");
  expect(head.tabIndex).toBe(0);
  expect(head.getAttribute("aria-expanded")).toBe("false");
  act(() => { head.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  expect(head.getAttribute("aria-expanded")).toBe("true");
});
