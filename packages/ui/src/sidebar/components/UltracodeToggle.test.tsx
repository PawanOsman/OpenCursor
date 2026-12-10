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
import { UltracodeToggle } from "./UltracodeToggle";
import type { Mode } from "../types";

let root: Root, container: HTMLDivElement;
const set = vi.fn();
const sw = () => container.querySelector<HTMLButtonElement>('[role="switch"]');
const dialog = () => document.querySelector('[role="dialog"]');
const click = (el: Element | null | undefined) => { expect(el).toBeTruthy(); act(() => (el as HTMLElement).click()); };
function render(ultracode: boolean, mode: Mode = "agent", running = false) {
  act(() => root.render(<UltracodeToggle ultracode={ultracode} mode={mode} running={running} onSessionSetting={set} />));
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  set.mockClear();
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

it("renders an accessible switch labelled Ultracode with a cost tooltip", () => {
  render(false);
  expect(sw()!.getAttribute("aria-checked")).toBe("false");
  expect(sw()!.getAttribute("aria-label")).toBe("Ultracode");
  expect(sw()!.title).toMatch(/many more tokens/);
  expect(sw()!.title).toMatch(/much more time/);
});

it("turning on asks first with the token and time warning, and Cancel changes nothing", () => {
  render(false);
  click(sw());
  expect(set).not.toHaveBeenCalled();
  const text = dialog()!.textContent!;
  expect(text).toContain("Turn on Ultracode?");
  expect(text).toMatch(/many more tokens/);
  expect(text).toMatch(/much more time/);
  expect(text).toMatch(/Sub-agents work in parallel in your workspace/);
  expect(text).toMatch(/press Stop at any time/);
  expect(text).toMatch(/this chat only/);
  click(dialog()!.querySelector("[data-cancel]"));
  expect(dialog()).toBeNull();
  expect(set).not.toHaveBeenCalled();
});

it("Turn on sends the patch", () => {
  render(false);
  click(sw());
  click(dialog()!.querySelector("[data-confirm]"));
  expect(set).toHaveBeenCalledTimes(1);
  expect(set).toHaveBeenCalledWith({ ultracodeEnabled: true });
  expect(dialog()).toBeNull();
});

it("turning off applies immediately without a dialog", () => {
  render(true);
  expect(sw()!.getAttribute("aria-checked")).toBe("true");
  click(sw());
  expect(dialog()).toBeNull();
  expect(set).toHaveBeenCalledWith({ ultracodeEnabled: false });
});

it("is available in every mode", () => {
  for (const mode of ["agent", "debug", "ask", "plan", "multitask", "project"] as const) {
    render(false, mode);
    expect(sw()!.disabled).toBe(false);
  }
  render(false, "multitask");
  click(sw());
  expect(dialog()).not.toBeNull();
});

it("says the change applies from the next message while a run is active", () => {
  render(false, "agent", true);
  expect(sw()!.title).toMatch(/next message/);
});
