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
import type { SessionFolder } from "@opencursor/core/shared/sessionFolders";
import type { ConversationSummary } from "../types";
import { History } from "./History";

let root: Root, container: HTMLDivElement;
const NOW = Date.now();
const FOLDERS: SessionFolder[] = [
  { id: "a", kind: "folder", path: "C:\\work\\alpha", name: "alpha", current: true, count: 1, lastActivityAt: NOW },
  { id: "b", kind: "folder", path: "C:\\work\\beta", name: "beta", current: false, count: 1, lastActivityAt: NOW },
];
const LIST: ConversationSummary[] = [{ id: "A", title: "Alpha task", updatedAt: NOW, folderId: "a" }, { id: "B", title: "Beta task", updatedAt: NOW, folderId: "b" }];
const mount = (extra: Partial<React.ComponentProps<typeof History>> = {}) => act(() => root.render(
  <History list={LIST} onSelect={vi.fn()} onDelete={vi.fn()} onClose={vi.fn()} folders={FOLDERS} {...extra} />));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe("History across folders", () => {
  it("shows the folder of every result when more than one folder owns sessions", () => {
    mount();
    expect([...container.querySelectorAll(".hi-folder")].map(el => el.textContent)).toEqual(["alpha", "beta"]);
  });

  it("shows no folder chips for a single folder or without a folder table (VS Code)", () => {
    mount({ folders: [FOLDERS[0]] });
    expect(container.querySelector(".hi-folder")).toBeNull();
    mount({ folders: undefined });
    expect(container.querySelector(".hi-folder")).toBeNull();
  });

  it("selects a result of another folder with the normal onSelect", () => {
    const onSelect = vi.fn();
    mount({ onSelect });
    act(() => container.querySelectorAll<HTMLElement>(".hi-text")[1].click());
    expect(onSelect).toHaveBeenCalledWith("B");
  });

  it("keeps a searching hint while results are partial and drops it when complete", () => {
    vi.useFakeTimers();
    const onSearch = vi.fn();
    mount({ onSearch });
    act(() => { vi.advanceTimersByTime(200); });
    const requestId = onSearch.mock.calls[0][2] as number;
    mount({ onSearch, results: { requestId, list: [LIST[0]], partial: true } });
    expect(container.querySelector(".history-searching")?.textContent).toContain("Searching other folders");
    expect(container.querySelectorAll(".history-item")).toHaveLength(1);
    mount({ onSearch, results: { requestId, list: LIST, partial: false } });
    expect(container.querySelector(".history-searching")).toBeNull();
    expect(container.querySelectorAll(".history-item")).toHaveLength(2);
    vi.useRealTimers();
  });
});
