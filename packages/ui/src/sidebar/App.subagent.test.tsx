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

vi.mock("../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));
vi.mock("./components/Composer", () => ({
  KIND_SVG: {}, applyFileIconTo: vi.fn(),
  Composer: () => <div data-testid="composer" />,
}));

let root: Root, container: HTMLDivElement;
let post: ReturnType<typeof vi.fn>;

function message(data: unknown) { act(() => window.dispatchEvent(new MessageEvent("message", { data }))); }
const task = (subStatus: string, extra: Record<string, unknown> = {}) => [
  { role: "user", text: "go" },
  { role: "assistant", startedAt: 1, endedAt: 2, blocks: [{ kind: "tool", callId: "w1", name: "Task", status: "completed", subStatus, input: { description: "Investigator", prompt: "look around", run_in_background: true }, subBlocks: [{ kind: "text", text: "partial notes" }], ...extra }] },
];
async function mount(turns: unknown[]) {
  vi.resetModules();
  const { App } = await import("./App");
  post = ((await import("../shared/vscode")).vscode.postMessage) as unknown as ReturnType<typeof vi.fn>;
  await act(async () => root.render(<App />));
  message({ type: "initialState", activeId: "A", mode: "ask", selectedModel: "api::model-A", turns, personas: [], activePersonaId: "default", hasProviders: true, runningConvIds: [], uiPrefs: { motion: "reduced" } });
  message({ type: "conversations", list: [{ id: "A", title: "Task A", updatedAt: 1 }], activeId: "A", runningConvIds: [] });
}
// A finished turn folds its work away behind "Worked for ..." unless background work it started is still running.
const expandWork = async () => { const toggle = [...container.querySelectorAll<HTMLElement>("[aria-expanded]")].find((el) => /Worked for/.test(el.textContent ?? "")); if (toggle && toggle.getAttribute("aria-expanded") !== "true") act(() => toggle.click()); };
const openCard = async () => { await expandWork(); act(() => { container.querySelector<HTMLElement>(".subagent-card")!.click(); }); };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("interrupted subagents", () => {
  it("shows Interrupted (app restarted) and a Resume button on the card", async () => {
    await mount(task("interrupted"));
    await expandWork();
    const card = container.querySelector(".subagent-card")!;
    expect(card.textContent).toContain("Interrupted (app restarted)");
    const resume = card.querySelector<HTMLButtonElement>("button.sub-resume")!;
    expect(resume).toBeTruthy();
    post.mockClear();
    act(() => resume.click());
    expect(post).toHaveBeenCalledWith({ type: "resumeSubagent", callId: "w1" });
    // The card itself did not open.
    expect(container.querySelector(".subagent-view")).toBeNull();
  });

  it("resumes by the collaborator id when the card belongs to a resumed one", async () => {
    await mount(task("interrupted", { input: { description: "Investigator", prompt: "go on", resume: "w0" } }));
    await expandWork();
    post.mockClear();
    act(() => container.querySelector<HTMLButtonElement>("button.sub-resume")!.click());
    expect(post).toHaveBeenCalledWith({ type: "resumeSubagent", callId: "w1", agentId: "w0" });
  });

  it("has no Resume button on a finished subagent, and no message box in an interrupted transcript", async () => {
    await mount(task("finished"));
    await expandWork();
    expect(container.querySelector(".subagent-card")).toBeTruthy();
    expect(container.querySelector("button.sub-resume")).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount(task("interrupted"));
    await openCard();
    expect(container.querySelector(".subagent-view")).toBeTruthy();
    expect(container.querySelector('input[aria-label="Message to Investigator"]')).toBeNull();
    expect(container.querySelector(".sub-interrupted")?.textContent).toContain("Interrupted (app restarted)");
  });
});

describe("messaging a subagent from its tab", () => {
  const field = () => container.querySelector<HTMLInputElement>('input[aria-label="Message to Investigator"]')!;
  const type = (value: string) => act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(field(), value);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });

  it("sends the text on Enter and clears the box", async () => {
    await mount(task("running", { detached: true }));
    await openCard();
    expect(field()).toBeTruthy();
    type("  Focus on the parser  ");
    post.mockClear();
    act(() => { field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(post).toHaveBeenCalledWith({ type: "messageSubagent", convId: "A", callId: "w1", text: "Focus on the parser" });
    expect(field().value).toBe("");
  });

  it("sends with the Send button, which is disabled while empty", async () => {
    await mount(task("running", { detached: true }));
    await openCard();
    const send = () => container.querySelector<HTMLButtonElement>(".subagent-composer-send")!;
    expect(send().disabled).toBe(true);
    type("hello");
    post.mockClear();
    act(() => send().click());
    expect(post).toHaveBeenCalledWith({ type: "messageSubagent", convId: "A", callId: "w1", text: "hello" });
  });

  it("is hidden once the subagent finished or was stopped", async () => {
    for (const status of ["finished", "cancelled", "error"]) {
      await mount(task(status));
      await openCard();
      expect(container.querySelector(".subagent-view")).toBeTruthy();
      expect(container.querySelector(".subagent-composer")).toBeNull();
      await act(async () => root.unmount());
      root = createRoot(container);
    }
  });
});
