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
import { App } from "./App";
import { vscode } from "../shared/vscode";
import { SAVED_LINGER_MS, SAVE_TIMEOUT_MS } from "./saveFlow";

const requestClose = vi.fn();
vi.mock("../shared/vscode", async () => ({
  vscode: { postMessage: vi.fn(), requestClose: (...a: unknown[]) => requestClose(...a) },
  requestHostClose: () => requestClose(),
}));
let root: Root;
let container: HTMLDivElement;
function receive(data: unknown) { act(() => window.dispatchEvent(new MessageEvent("message", { data }))); }
function saveButton(): HTMLButtonElement { return container.querySelector(".btn-save") as HTMLButtonElement; }
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<App />));
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("Save shows Saving, then Saved, then asks the host to close", () => {
  expect(saveButton().textContent).toContain("Save");
  act(() => saveButton().click());
  expect(saveButton().textContent).toContain("Saving…");
  expect(saveButton().disabled).toBe(true);
  expect(vi.mocked(vscode.postMessage).mock.calls.some(([m]) => (m as any).type === "saveSettings")).toBe(true);
  receive({ type: "saveSuccess" });
  expect(saveButton().textContent).toContain("Saved");
  expect(requestClose).not.toHaveBeenCalled();
  act(() => { vi.advanceTimersByTime(SAVED_LINGER_MS + 10); });
  expect(requestClose).toHaveBeenCalledTimes(1);
  expect(saveButton().textContent).toContain("Save");
});

it("a failed save stays open with the error and offers Retry save", () => {
  act(() => saveButton().click());
  receive({ type: "saveError", message: "disk full" });
  expect(saveButton().textContent).toContain("Retry save");
  expect(container.textContent).toContain("disk full");
  act(() => { vi.advanceTimersByTime(SAVED_LINGER_MS * 3); });
  expect(requestClose).not.toHaveBeenCalled();
});

it("a timed-out save shows an error, and a late success still completes", () => {
  act(() => saveButton().click());
  act(() => { vi.advanceTimersByTime(SAVE_TIMEOUT_MS + 10); });
  expect(saveButton().textContent).toContain("Retry save");
  expect(container.textContent).toContain("timed out");
  receive({ type: "saveSuccess" });
  expect(saveButton().textContent).toContain("Saved");
  act(() => { vi.advanceTimersByTime(SAVED_LINGER_MS + 10); });
  expect(requestClose).toHaveBeenCalledTimes(1);
});
