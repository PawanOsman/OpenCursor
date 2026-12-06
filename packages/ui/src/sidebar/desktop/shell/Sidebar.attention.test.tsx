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
import type { ConversationSummary } from "../../types";
import type { ThreadAttention } from "../types";
import { Sidebar } from "./Sidebar";
import { DEFAULT_SIDEBAR_PREFS } from "./sidebarModel";

let root: Root, container: HTMLDivElement;
const conv = (id: string): ConversationSummary => ({ id, title: `Task ${id}`, updatedAt: Date.now() - 1000 });
const LIST = ["working", "input", "done", "error", "plain"].map(conv);

function mount(running: string[], attention: [string, ThreadAttention][]) {
  act(() => root.render(<Sidebar conversations={LIST} activeId="plain" runningIds={new Set(running)} attention={new Map(attention)} prefs={DEFAULT_SIDEBAR_PREFS} setPrefs={vi.fn()}
    onNew={vi.fn()} onSearch={vi.fn()} onCustomize={vi.fn()} onSettings={vi.fn()} onSelect={vi.fn()} onFork={vi.fn()} onPin={vi.fn()} onArchive={vi.fn()} onDelete={vi.fn()} onExport={vi.fn()} />));
}
const row = (id: string) => container.querySelector<HTMLElement>(`[data-conversation-id="${id}"]`)!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe("conversation list status", () => {
  it("flags only the conversations that need a look, each with its own state", () => {
    mount(["working", "input"], [["input", "input"], ["done", "done"], ["error", "error"]]);
    expect(row("working").dataset.state).toBe("working");
    expect(row("input").dataset.state).toBe("input");
    expect(row("done").dataset.state).toBe("done");
    expect(row("error").dataset.state).toBe("error");
    expect(row("plain").dataset.state).toBeUndefined();
  });

  it("names each state for assistive technology and shows the spinner only for work in progress", () => {
    mount(["working", "input"], [["input", "input"], ["done", "done"], ["error", "error"]]);
    expect(row("working").querySelector("[aria-label=Running]")).not.toBeNull();
    expect(row("input").querySelector("[aria-label=\"Waiting for your answer\"]")).not.toBeNull();
    expect(row("input").querySelector("[aria-label=Running]")).toBeNull();
    expect(row("done").querySelector("[aria-label=\"Finished, not opened yet\"]")).not.toBeNull();
    expect(row("error").querySelector("[aria-label=\"Stopped with an error, not opened yet\"]")).not.toBeNull();
    expect(row("plain").querySelector("[role=img], [role=status]")).toBeNull();
  });

  it("clears the flag once it is no longer reported", () => {
    mount([], [["done", "done"]]);
    expect(row("done").dataset.state).toBe("done");
    mount([], []);
    expect(row("done").dataset.state).toBeUndefined();
  });
});
