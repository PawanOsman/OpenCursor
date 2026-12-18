/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Saving composer drafts sends every draft with its attachments: it waits for a pause in typing, and is flushed
// whenever the user leaves (focus, conversation, window), so nothing typed is lost.
// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { vscode } from "../shared/vscode";
import { setMotionPreference } from "../shared/motionPreference";
import { DRAFT_SYNC_DELAY_MS } from "./draftSync";
import type { InMessage, OutMessage, UiPrefs } from "./types";

vi.mock("../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));

let root: Root, container: HTMLDivElement;
let mounted = false;
const sharedKey = "\u0000shared";
const uiPrefs: UiPrefs = { chatTextSize: "default", motion: "reduced", submitWithCtrlEnter: false, maxTabCount: 0, completionSound: false, perTabDrafts: false };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setMotionPreference("reduced");
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<App />));
  mounted = true;
  message({ type: "initialState", mode: "agent", selectedModel: "", turns: [], personas: [], activePersonaId: "default", hasProviders: true, runningConvIds: [], uiPrefs, workspaceState: { openTabs: [], drafts: {} } });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.mocked(vscode.postMessage).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  if (mounted) act(() => root.unmount());
  container.remove();
  setMotionPreference("full");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function message(data: InMessage) {
  act(() => window.dispatchEvent(new MessageEvent("message", { data })));
}
const editor = () => container.querySelector<HTMLElement>(".composer .editor")!;
const draftWrites = () => vi.mocked(vscode.postMessage).mock.calls
  .map(([value]) => value as OutMessage)
  .filter((value): value is Extract<OutMessage, { type: "updateChatWorkspace" }> => value.type === "updateChatWorkspace" && value.state.drafts != null);
const lastDraft = () => draftWrites().at(-1)?.state.drafts?.[sharedKey]?.text;

function type(text: string) {
  act(() => {
    editor().focus();
    const range = document.createRange();
    range.selectNodeContents(editor());
    range.collapse(false);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { files: [], items: [], getData: (kind: string) => kind === "text/plain" ? text : "" } });
    editor().dispatchEvent(paste);
  });
}

it("sends the drafts once after typing pauses, not on every change", () => {
  type("one");
  type("-two");
  type("-three");
  expect(draftWrites()).toHaveLength(0);
  act(() => { vi.advanceTimersByTime(DRAFT_SYNC_DELAY_MS - 1); });
  expect(draftWrites()).toHaveLength(0);
  act(() => { vi.advanceTimersByTime(1); });
  expect(draftWrites()).toHaveLength(1);
  expect(lastDraft()).toBe("one-two-three");
  act(() => { vi.advanceTimersByTime(DRAFT_SYNC_DELAY_MS * 4); });
  expect(draftWrites()).toHaveLength(1);
});

it("flushes when focus leaves the composer", () => {
  type("typed then left");
  expect(draftWrites()).toHaveLength(0);
  act(() => { editor().dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
  expect(draftWrites()).toHaveLength(1);
  expect(lastDraft()).toBe("typed then left");
  act(() => { vi.advanceTimersByTime(DRAFT_SYNC_DELAY_MS * 4); });
  expect(draftWrites()).toHaveLength(1);
});

it("flushes when the window loses focus or is hidden", () => {
  type("a");
  act(() => { window.dispatchEvent(new Event("blur")); });
  expect(lastDraft()).toBe("a");
  type("b");
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  expect(lastDraft()).toBe("ab");
  expect(draftWrites()).toHaveLength(2);
});

it("flushes before another conversation is shown", () => {
  type("unsent thought");
  expect(draftWrites()).toHaveLength(0);
  message({ type: "loadConversation", activeId: "B", turns: [], running: false });
  expect(draftWrites().length).toBeGreaterThanOrEqual(1);
  expect(draftWrites()[0].state.drafts?.[sharedKey]?.text).toBe("unsent thought");
});

it("flushes when the chat is closed", () => {
  type("last words");
  expect(draftWrites()).toHaveLength(0);
  act(() => root.unmount());
  mounted = false;
  expect(draftWrites()).toHaveLength(1);
  expect(lastDraft()).toBe("last words");
});

it("sends nothing when nothing is waiting", () => {
  act(() => { window.dispatchEvent(new Event("blur")); editor().dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
  expect(draftWrites()).toHaveLength(0);
});
