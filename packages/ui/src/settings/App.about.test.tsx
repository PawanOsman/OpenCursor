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

const requestClose = vi.fn();
vi.mock("../shared/vscode", async () => ({
  vscode: { postMessage: vi.fn(), requestClose: (...a: unknown[]) => requestClose(...a) },
  requestHostClose: () => requestClose(),
}));
let root: Root;
let container: HTMLDivElement;
function receive(data: unknown) { act(() => window.dispatchEvent(new MessageEvent("message", { data }))); }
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


it("About shows the version the host reported", () => {
  receive({ type: "loadSettings", settings: {}, apiKey: "", version: "4.5.6" });
  receive({ type: "navigate", section: "about" });
  expect(container.textContent).toContain("Version 4.5.6");
});

it("About shows no version line when the host sent none", () => {
  receive({ type: "loadSettings", settings: {}, apiKey: "" });
  receive({ type: "navigate", section: "about" });
  expect(container.textContent).not.toContain("Version ");
});
