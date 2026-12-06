/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// @vitest-environment jsdom
// The per-session Custom Computer use rules dialog: unlimited limits and the display scope row, fed by the desktop API.
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_COMPUTER_USE } from "@opencursor/core/agent/computer/types";
import { customFromGlobal, type ComputerCustomRules } from "@opencursor/core/agent/computer/custom";
import { ComputerRulesDialog } from "./RulesDialogs";

let root: Root;
let container: HTMLDivElement;
const onSave = vi.fn();
let pushDisplays: ((list: unknown[]) => void) | undefined;
const main = { id: "7", index: 1, name: "Main", primary: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
const side = { id: "8", index: 2, name: "Side", primary: false, bounds: { x: 1920, y: 0, width: 1280, height: 720 }, scaleFactor: 1.25 };

const globalRules = customFromGlobal({ ...DEFAULT_COMPUTER_USE, enabled: true });
const byLabel = <T extends Element = HTMLElement>(label: string) => document.querySelector<T>(`[aria-label="${label}"]`);
const click = (element: Element | null | undefined) => { expect(element).toBeTruthy(); act(() => { (element as HTMLElement).click(); }); };
const saveButton = () => [...document.querySelectorAll("button")].find((b) => /^save/i.test(b.textContent?.trim() ?? ""));

async function mount(rules: ComputerCustomRules = globalRules) {
  await act(async () => { root.render(<ComputerRulesDialog rules={rules} globalRules={globalRules} started={false} onSave={onSave} onCancel={() => undefined} />); });
  await act(async () => { await Promise.resolve(); });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onSave.mockClear();
  pushDisplays = undefined;
  (window as unknown as { desktop?: unknown }).desktop = {
    computer: { displays: vi.fn(async () => [main, side]), onDisplays: vi.fn((fn: (list: unknown[]) => void) => { pushDisplays = fn; return () => undefined; }) },
  };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); delete (window as unknown as { desktop?: unknown }).desktop; });

describe("Custom Computer use rules dialog", () => {
  it("has the Unlimited switches for the limits and saves 0", async () => {
    await mount();
    expect(byLabel("Actions per run unlimited")).not.toBeNull();
    expect(byLabel("Steps per batch unlimited")).not.toBeNull();
    expect(byLabel("Screenshot size native")).not.toBeNull();
    // the inactivity timeout and the capture engine stay global
    expect(byLabel("Inactivity timeout never")).toBeNull();
    click(byLabel("Characters per type call unlimited"));
    click(saveButton());
    expect(onSave).toHaveBeenCalled();
    expect(onSave.mock.calls[0][0].maxTypeChars).toBe(0);
  });

  it("shows the display scope row with the displays of the desktop API and saves a custom selection", async () => {
    await mount();
    expect(document.querySelectorAll(".computer-display")).toHaveLength(2);
    expect(document.body.textContent).toContain("1280 x 720 @ 125% at (1920, 0)");
    click(byLabel("Displays the agent sees"));
    click([...document.querySelectorAll('[role="option"]')].find((item) => item.textContent === "Custom"));
    click(byLabel("Display 2 Side"));
    click(saveButton());
    expect(onSave.mock.calls[0][0]).toMatchObject({ displayScope: "custom", displays: ["7", "8"] });
  });

  it("follows live display changes", async () => {
    await mount();
    expect(document.querySelectorAll(".computer-display")).toHaveLength(2);
    act(() => pushDisplays?.([main]));
    expect(document.querySelectorAll(".computer-display")).toHaveLength(1);
  });

  it("has the automatic screenshot mode and pointer motion rows", async () => {
    await mount();
    expect(byLabel("Screenshot after input actions")).not.toBeNull();
    expect(byLabel("Pointer movement")).not.toBeNull();
  });
});
