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

vi.mock("../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));
let root: Root;
let container: HTMLDivElement;
function receive(data: unknown) { act(() => window.dispatchEvent(new MessageEvent("message", { data }))); }
function button(label: string): HTMLButtonElement {
  const element = [...container.querySelectorAll("button")].find(item => item.textContent?.trim() === label);
  if (!element) throw new Error(`Missing button: ${label}`);
  return element;
}
function posted(type: string): any[] { return vi.mocked(vscode.postMessage).mock.calls.map(([message]) => message as any).filter(message => message.type === type); }
const provider = { id: "gateway", kind: "openai", name: "Gateway", baseUrl: "https://gateway.example/v1", hasKey: true };
const modelList = [{ id: "kept-model", name: "Kept model", kind: "openai", providerId: "gateway", scopedId: "gateway::kept-model" }];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<App />));
  receive({ type: "features", features: { providers: [provider] }, modelCatalog: [] });
  act(() => button("Models").click());
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

it("asks for cached models on open and forces a refresh only from Refresh all", () => {
  expect(posted("fetchAllModels")).toEqual([{ type: "fetchAllModels" }]);
  act(() => button("Refresh all").click());
  expect(posted("fetchAllModels").slice(-1)[0]).toEqual({ type: "fetchAllModels", force: true });
});

it("keeps the global list when a per-provider reply arrives and shows source status on the provider header", () => {
  receive({ type: "modelsFetched", models: ["kept-model"], modelList, status: { refreshing: false, sources: [
    { scope: "gateway", providerId: "gateway", providerName: "Gateway", status: "stale", error: "HTTP 502" },
  ] } });
  expect(container.textContent).toContain("0/1 enabled");
  const badge = container.querySelector<HTMLElement>("[data-model-source-problem]")!;
  expect(badge.textContent).toBe("stale");
  expect(badge.title).toBe("HTTP 502");
  // A legacy per-provider reply must not replace the global list.
  receive({ type: "modelsFetched", providerId: "gateway", models: [] });
  expect(container.textContent).toContain("0/1 enabled");
  receive({ type: "modelsFetched", models: ["kept-model"], modelList, status: { refreshing: true, sources: [] } });
  expect(container.querySelector("[data-model-source-problem]")).toBeNull();
  expect(button("Refresh all").disabled).toBe(true);
});
