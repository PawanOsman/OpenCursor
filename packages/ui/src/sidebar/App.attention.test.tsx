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
import type { DesktopLayoutProps, DesktopUi } from "./desktop/types";

vi.mock("../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));
vi.mock("./components/Composer", () => ({ KIND_SVG: {}, applyFileIconTo: vi.fn(), Composer: () => <div data-testid="composer" /> }));

let root: Root, container: HTMLDivElement;
let layoutProps: DesktopLayoutProps | undefined;
const ui: DesktopUi = {
  Layout: (props) => { layoutProps = props; return <div data-testid="layout">{props.chat}</div>; },
  EnvPills: () => <div />,
};
const message = (data: unknown) => act(() => window.dispatchEvent(new MessageEvent("message", { data })));
const event = (convId: string, ev: unknown) => message({ type: "agentEvent", convId, event: ev });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  layoutProps = undefined;
  document.documentElement.dataset.host = "desktop";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.resetModules();
  const { App } = await import("./App");
  await act(async () => root.render(<App desktop={{ environment: { workspace: "C:\proj", branch: "main" }, onChooseFolder: vi.fn(), ui }} />));
  message({ type: "initialState", activeId: "A", mode: "agent", selectedModel: "api::model-A", turns: [{ role: "user", text: "Task A" }], personas: [], activePersonaId: "default" });
  message({ type: "conversations", list: [{ id: "A", title: "Task A", updatedAt: 2 }, { id: "B", title: "Task B", updatedAt: 1 }], activeId: "A" });
});
afterEach(() => { act(() => root.unmount()); container.remove(); delete document.documentElement.dataset.host; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** A background conversation runs, answers, and finishes. */
function finishRun(convId: string, answer: string) {
  message({ type: "runStarted", convId, turns: [{ role: "user", text: "ask me something" }] });
  event(convId, { type: "text-delta", text: answer });
  event(convId, { type: "run-status", status: "finished" });
}

describe("conversation attention", () => {
  it("flags a finished run whose last message is a question as waiting for an answer", () => {
    finishRun("B", "What is 7 × 8?");
    expect(layoutProps?.attention?.get("B")).toBe("input");
  });

  it("flags a question that follows tool work, a run result and an empty trailing text block", () => {
    message({ type: "runStarted", convId: "B", turns: [{ role: "user", text: "wait 5 seconds and ask me" }] });
    event("B", { type: "tool-call-started", callId: "t1", name: "Bash", input: { command: "sleep 5" } });
    event("B", { type: "tool-call-completed", callId: "t1", result: "" } as never);
    event("B", { type: "text-delta", text: "What is 7 × 8?" });
    event("B", { type: "text-delta", text: "" });
    event("B", { type: "run-result", text: "What is 7 × 8?", durationMs: 9000 });
    event("B", { type: "run-status", status: "finished" });
    expect(layoutProps?.attention?.get("B")).toBe("input");
  });

  it("flags a background conversation from the host's report alone, since its transcript events never arrive", () => {
    message({ type: "runStarted", convId: "B", turns: [{ role: "user", text: "ask me" }] });
    message({ type: "threadAttention", convId: "B", state: "question" });
    expect(layoutProps?.attention?.get("B")).toBe("input");
    message({ type: "threadAttention", convId: "B", state: null });
    expect(layoutProps?.attention?.has("B")).toBe(false);
    // The run ends on a question the list never saw as text.
    message({ type: "threadAttention", convId: "B", state: "reply" });
    event("B", { type: "run-status", status: "finished" });
    expect(layoutProps?.attention?.get("B")).toBe("input");
  });

  it("lists a conversation once when the host names it twice", () => {
    message({ type: "conversations", list: [{ id: "A", title: "Task A", updatedAt: 2 }, { id: "B", title: "Task B", updatedAt: 1 }, { id: "B", title: "Task B", updatedAt: 1 }], activeId: "A" });
    expect(layoutProps?.conversations.map((c: { id: string }) => c.id)).toEqual(["A", "B"]);
  });

  it("flags a finished run that ends in a statement as finished and unseen", () => {
    finishRun("B", "All done.");
    expect(layoutProps?.attention?.get("B")).toBe("done");
  });

  it("flags a background conversation as soon as the agent opens a question, without switching to it", () => {
    message({ type: "runStarted", convId: "B", turns: [{ role: "user", text: "ask me" }] });
    expect(layoutProps?.attention?.has("B")).toBe(false);
    event("B", { type: "tool-call-started", callId: "q1", name: "AskQuestion", input: { questions: [{ id: "a", prompt: "What is 7 × 8?" }] } });
    expect(layoutProps?.attention?.get("B")).toBe("input");
  });

  it("clears the waiting flag when the user writes again", () => {
    finishRun("B", "What is 7 × 8?");
    message({ type: "runStarted", convId: "B" });
    expect(layoutProps?.attention?.has("B")).toBe(false);
  });
});
