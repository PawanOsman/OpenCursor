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
import { ApprovalPicker } from "./ApprovalPicker";
import { vscode } from "../../shared/vscode";
import { setMotionPreference } from "../../shared/motionPreference";
import { policy as basePolicy, view } from "../sessionViewFixtures";

vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));
let root: Root, container: HTMLDivElement;
const set = vi.fn();
const policy = basePolicy;
const trigger = () => container.querySelector("button")!;
const items = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
const agentItems = () => items().slice(0, 4);
const computerItems = () => items().slice(4);
const cview = (c: Partial<ReturnType<typeof view>["computer"]> = {}) => view({}, { enabled: true, effective: true, ...c }).computer;
const dialogEl = () => document.querySelector('[role="dialog"]');
const click = (el: Element | null | undefined) => { expect(el).toBeTruthy(); act(() => (el as HTMLElement).click()); };
function key(target: HTMLElement, key: string) {
  act(() => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
}
function mount(agentPreset: "ask" | "review" | "allow" | "custom" | undefined, computer: ReturnType<typeof cview>) {
  act(() => root.render(<ApprovalPicker policy={policy} agentPreset={agentPreset} computer={computer} onSessionSetting={set} />));
}
beforeEach(() => {
  setMotionPreference("reduced");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks(); container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); setMotionPreference("full"); vi.unstubAllGlobals(); });

it("keeps the classic menu when the session has Computer use off, and routes the choice through the session patch", () => {
  mount("ask", view().computer);
  click(trigger());
  expect(items()).toHaveLength(4);
  expect(document.querySelector(".approval-menu.is-combined")).toBeNull();
  click(items()[1]);
  expect(set).toHaveBeenCalledWith({ agentApproval: "review" });
  expect(vscode.postMessage).not.toHaveBeenCalled();
});

it("shows agent and computer sections with a summarising label when Computer use is on", () => {
  mount("allow", cview({ approval: "new-apps" }));
  expect(trigger().textContent).toBe("Full access · Computer: New apps");
  expect(trigger().className).toContain("is-full-access");
  expect(trigger().getAttribute("aria-label")).toBe("Change approvals: Full access · Computer: New apps");
  click(trigger());
  expect(document.querySelector(".approval-menu.is-combined")).toBeTruthy();
  expect(document.querySelector(".approval-menu-heading")?.textContent).toContain("How should OpenCursor actions be approved?");
  expect([...document.querySelectorAll('[role="group"]')].map((g) => g.querySelector(".approval-menu-section")?.textContent)).toEqual(["Agent actions", "Computer use"]);
  expect(agentItems().map((i) => i.getAttribute("aria-checked"))).toEqual(["false", "false", "true", "false"]);
  expect(computerItems().map((i) => i.querySelector(".approval-menu-label")?.textContent)).toEqual(["Ask for every action", "Ask for new apps", "Automatic", "Full access", "Custom"]);
  expect(computerItems().map((i) => i.getAttribute("aria-checked"))).toEqual(["false", "true", "false", "false", "false"]);
  expect(document.activeElement).toBe(agentItems()[2]);
});

it("moves with arrows within a column and between columns", () => {
  mount("ask", cview({ approval: "auto" }));
  key(trigger(), "ArrowDown");
  expect(document.activeElement).toBe(agentItems()[0]);
  key(agentItems()[0], "ArrowUp"); expect(document.activeElement).toBe(agentItems()[3]);
  key(agentItems()[3], "ArrowRight"); expect(document.activeElement).toBe(computerItems()[2]);
  key(computerItems()[2], "ArrowDown"); expect(document.activeElement).toBe(computerItems()[3]);
  key(computerItems()[3], "ArrowDown"); expect(document.activeElement).toBe(computerItems()[4]);
  key(computerItems()[4], "ArrowDown"); expect(document.activeElement).toBe(computerItems()[0]);
  key(computerItems()[0], "End"); expect(document.activeElement).toBe(computerItems()[4]);
  key(computerItems()[4], "ArrowLeft"); expect(document.activeElement).toBe(agentItems()[0]);
  key(agentItems()[0], "Escape");
  expect(items()).toHaveLength(0); expect(document.activeElement).toBe(trigger());
  expect(set).not.toHaveBeenCalled();
});

it("sets the computer approval mode for the session and closes the menu", () => {
  mount("ask", cview());
  click(trigger());
  click(computerItems()[2]);
  expect(set).toHaveBeenCalledWith({ computerApproval: "auto" });
  expect(items()).toHaveLength(0);
});

it("gates computer Full access behind the warning dialog and only then sends the confirmation", () => {
  mount("ask", cview());
  click(trigger());
  click(computerItems()[3]);
  expect(set).not.toHaveBeenCalled();
  expect(dialogEl()?.textContent).toContain("Turn on Full access?");
  const danger = [...document.querySelectorAll("button")].find((b) => b.textContent === "Turn on Full access") as HTMLButtonElement;
  expect(danger.disabled).toBe(true);
  click(document.querySelector('input[type="checkbox"]'));
  expect(danger.disabled).toBe(false);
  click(danger);
  expect(set).toHaveBeenCalledWith({ computerApproval: "full", computerFullConfirmed: true });
  expect(dialogEl()).toBeNull();
});

it("cancelling the Full access warning changes nothing", () => {
  mount("ask", cview());
  click(trigger());
  click(computerItems()[3]);
  click([...document.querySelectorAll("button")].find((b) => b.textContent === "Cancel"));
  expect(set).not.toHaveBeenCalled(); expect(dialogEl()).toBeNull();
});

it("skips the warning only when this session confirmed it and Settings does not ask to reconfirm", () => {
  mount("ask", cview({ fullConfirmed: true }));
  click(trigger());
  click(computerItems()[3]);
  expect(set).toHaveBeenCalledWith({ computerApproval: "full" });
  set.mockClear();
  mount("ask", cview({ fullConfirmed: true, reconfirmFullAccess: true }));
  click(trigger());
  click(computerItems()[3]);
  expect(set).not.toHaveBeenCalled(); expect(dialogEl()).toBeTruthy();
});

it("warns on the chip when computer Full access is active, and leaving it needs no dialog", () => {
  mount("ask", cview({ approval: "full", fullConfirmed: true }));
  expect(trigger().textContent).toBe("Ask for approval · Computer: Full");
  expect(trigger().className).toContain("is-full-access");
  click(trigger());
  click(computerItems()[0]);
  expect(set).toHaveBeenCalledWith({ computerApproval: "ask" });
});

it("disables the computer column with the reason while Computer use is blocked, and links to its settings", () => {
  mount("ask", cview({ masterEnabled: false, effective: false }));
  click(trigger());
  expect(computerItems().every((i) => i.disabled)).toBe(true);
  expect(document.querySelector(".approval-menu-note")?.textContent).toBe("Turned off in Settings > Computer use");
  click(computerItems()[0]);
  expect(set).not.toHaveBeenCalled();
  click(document.querySelector(".approval-menu-footer .approval-menu-learn"));
  expect(vscode.postMessage).toHaveBeenCalledWith({ type: "openSettings", section: "computer" });
});

it("offers a Computer use settings link and a Turn off button in the footer", () => {
  mount("ask", cview());
  click(trigger());
  click(document.querySelector(".approval-menu-footer .approval-menu-learn"));
  expect(vscode.postMessage).toHaveBeenCalledWith({ type: "openSettings", section: "computer" });
  click(trigger());
  click(document.querySelector(".approval-menu-off"));
  expect(set).toHaveBeenCalledWith({ computerEnabled: false });
});

it("Custom marks the session custom and opens Settings > Behavior", () => {
  mount("ask", cview());
  click(trigger());
  click(agentItems()[3]);
  expect(set).toHaveBeenCalledWith({ agentApproval: "custom" });
  expect(vscode.postMessage).toHaveBeenCalledWith({ type: "openSettings", section: "behavior" });
});

it("falls back to the VS Code behaviour without session settings: no combined menu, legacy message", () => {
  act(() => root.render(<ApprovalPicker policy={policy} computer={cview()} />));
  click(trigger());
  expect(document.querySelector(".approval-menu.is-combined")).toBeNull();
  expect(trigger().textContent).toBe("Ask for approval");
  click(items()[1]);
  expect(vscode.postMessage).toHaveBeenCalledWith({ type: "setApprovalPreset", preset: "review" });
});

it("ignores arrow keys while focus is on the footer link or Turn off", () => {
  mount("ask", cview({ approval: "auto" }));
  click(trigger());
  const off = document.querySelector<HTMLButtonElement>(".approval-menu-off")!;
  act(() => off.focus());
  key(off, "ArrowDown"); expect(document.activeElement).toBe(off);
  key(off, "ArrowRight"); expect(document.activeElement).toBe(off);
});
