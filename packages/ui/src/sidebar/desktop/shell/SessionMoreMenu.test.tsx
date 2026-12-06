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
import { openMenuPath, menuRow } from "../menu/menuTestUtils";
import type { SessionMenuModel } from "../menu/menuTypes";
import { SessionMoreMenu } from "./SessionMoreMenu";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

const model = (extra: Partial<SessionMenuModel> = {}): SessionMenuModel => ({
  canAct: true, running: false, pinned: false, onPin: vi.fn(), onFork: vi.fn(), onArchive: vi.fn(), onDelete: vi.fn(), onExport: vi.fn(),
  onNewWorktree: vi.fn(), onReview: vi.fn(), onGoal: vi.fn(), onSteer: vi.fn(), onToggleOutputEdits: vi.fn(), onOpenBrowser: vi.fn(), ...extra,
});
const open = () => act(() => container.querySelector<HTMLElement>("[aria-label='More']")!.click());

describe("SessionMoreMenu", () => {
  it("groups the old flat list into Workflows and Conversation submenus", () => {
    act(() => root.render(<SessionMoreMenu model={model()} />));
    open();
    const root0 = [...document.querySelectorAll(".dk-menu")][0];
    expect([...root0.querySelectorAll("[role^='menuitem']")].map(row => row.querySelector(".dk-menu-text")?.textContent)).toEqual(["Workflows", "Conversation", "New worktree chat", "Open Browser Tab"]);
  });

  it("runs workflow and conversation actions", () => {
    const m = model();
    act(() => root.render(<SessionMoreMenu model={m} />));
    open();
    openMenuPath(["Workflows", "Review code"]);
    expect(m.onReview).toHaveBeenCalled();
    open();
    openMenuPath(["Conversation", "Fork conversation"]);
    expect(m.onFork).toHaveBeenCalled();
    open();
    openMenuPath(["Conversation", "Export", "JSON (.json)"]);
    expect(m.onExport).toHaveBeenCalledWith("json");
  });

  it("reflects running and edit-output state", () => {
    act(() => root.render(<SessionMoreMenu model={model({ running: true, allowOutputEdits: true })} />));
    open();
    openMenuPath(["Conversation"]);
    expect(menuRow("Fork conversation")!.hasAttribute("aria-disabled")).toBe(true);
    expect(menuRow("Allow editing model output")!.getAttribute("aria-checked")).toBe("true");
  });
});
