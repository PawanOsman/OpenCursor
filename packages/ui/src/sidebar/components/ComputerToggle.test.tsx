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
import { ComputerToggle } from "./ComputerToggle";
import { view } from "../sessionViewFixtures";

let root: Root, container: HTMLDivElement;
const set = vi.fn();
const chip = () => container.querySelector<HTMLButtonElement>(".composer-computer-trigger");
const dialog = () => document.querySelector('[role="dialog"]');
const click = (el: Element | null | undefined) => { expect(el).toBeTruthy(); act(() => (el as HTMLElement).click()); };
function render(computer: Partial<ReturnType<typeof view>["computer"]>, running = false) {
  act(() => root.render(<ComputerToggle computer={view({}, computer).computer} running={running} onSessionSetting={set} />));
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  set.mockClear();
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

it("is not rendered in VS Code", () => {
  render({ available: false, reason: "not-desktop" });
  expect(chip()).toBeNull();
});

it("toggles the session when the master switch is on", () => {
  render({});
  expect(chip()!.getAttribute("aria-pressed")).toBe("false");
  click(chip());
  expect(set).toHaveBeenLastCalledWith({ computerEnabled: true });
  render({ enabled: true, effective: true });
  expect(chip()!.getAttribute("aria-pressed")).toBe("true");
  expect(chip()!.className).toContain("is-on");
  click(chip());
  expect(set).toHaveBeenLastCalledWith({ computerEnabled: false });
});

it("asks before turning the Settings master switch on, and Cancel changes nothing", () => {
  render({ masterEnabled: false });
  click(chip());
  expect(set).not.toHaveBeenCalled();
  expect(dialog()?.textContent).toContain("Turn on Computer use?");
  // The safe button has focus; Escape cancels.
  expect(document.activeElement?.textContent).toBe("Cancel");
  act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  expect(dialog()).toBeNull();
  expect(set).not.toHaveBeenCalled();
  click(chip());
  click([...document.querySelectorAll("button")].find((b) => b.textContent === "Cancel"));
  expect(set).not.toHaveBeenCalled();
});

it("confirming sends the master confirmation together with the enable", () => {
  render({ masterEnabled: false });
  click(chip());
  click([...document.querySelectorAll("button")].find((b) => b.textContent === "Turn on Computer use"));
  expect(set).toHaveBeenCalledWith({ computerEnabled: true, computerMasterConfirmed: true });
  expect(dialog()).toBeNull();
});

it("shows a blocked chip when intent is on but the master switch is off, and clicking it re-opens the confirmation instead of turning it off", () => {
  render({ masterEnabled: false, enabled: true, effective: false });
  expect(chip()!.className).toContain("is-blocked");
  expect(chip()!.title).toContain("Turned off in Settings");
  click(chip());
  expect(set).not.toHaveBeenCalled();
  expect(dialog()).toBeTruthy();
});

it("is disabled with a reason when the host cannot control the computer", () => {
  render({ available: false, reason: "container" });
  expect(chip()!.disabled).toBe(true);
  expect(chip()!.title).toBe("Not available in container mode");
  click(chip());
  expect(set).not.toHaveBeenCalled();
});

it("tells the user a change applies to the next message while a run is active", () => {
  render({ enabled: true, effective: true }, true);
  expect(chip()!.title).toContain("next message");
});

it("lets the user clear an on-intent that became unavailable (container mode)", () => {
  render({ available: false, reason: "container", enabled: true, effective: false });
  expect(chip()!.disabled).toBe(false);
  click(chip());
  expect(set).toHaveBeenLastCalledWith({ computerEnabled: false });
});

it("explains that Ask, Plan and Multitask modes do not offer the tool", () => {
  render({ enabled: true, effective: false, modeBlocked: true });
  expect(chip()!.className).toContain("is-blocked");
  expect(chip()!.title).toContain("only works in Agent mode");
});
