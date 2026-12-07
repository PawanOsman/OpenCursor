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
import type { DesktopUi } from "./desktop/types";
import { vscode } from "../shared/vscode";

vi.mock("../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));
let composerProps: { suggestedPrompt?: string } = {};
vi.mock("./components/Composer", () => ({
  KIND_SVG: {}, applyFileIconTo: vi.fn(),
  Composer: (props: { suggestedPrompt?: string }) => { composerProps = props; return <div data-testid="composer" />; },
}));

let root: Root, container: HTMLDivElement;
const ui: DesktopUi = {
  Layout: (props) => <div data-testid="layout">{props.chat}</div>,
  EnvPills: () => <div />,
};
const message = (data: unknown) => act(() => window.dispatchEvent(new MessageEvent("message", { data })));
const offer = { text: "Run the full test suite now?", options: [{ label: "Run tests", message: "Yes, run the full test suite and fix what fails." }, { label: "Not now", message: "No, leave it as it is." }] };

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  composerProps = {};
  document.documentElement.dataset.host = "desktop";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.resetModules();
  const { App } = await import("./App");
  await act(async () => root.render(<App desktop={{ environment: { workspace: "C:\proj", branch: "main" }, onChooseFolder: vi.fn(), ui }} />));
  message({ type: "initialState", activeId: "A", mode: "agent", selectedModel: "api::model-A", turns: [{ role: "user", text: "Task A" }, { role: "assistant", blocks: [{ kind: "text", text: "Done." }], startedAt: 1, endedAt: 2 }], runningConvIds: [], personas: [], activePersonaId: "default" });
  message({ type: "conversations", list: [{ id: "A", title: "Task A", updatedAt: 2 }], activeId: "A" });
  vi.mocked(vscode.postMessage).mockClear();
});
afterEach(() => { act(() => root.unmount()); container.remove(); delete document.documentElement.dataset.host; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const header = () => container.querySelector<HTMLElement>('[aria-label="Running tasks"]');
const rows = () => [...container.querySelectorAll(".tasks-item")].map((row) => row.textContent);
const withTasks = (status: "running" | "finished") => message({
  type: "initialState", activeId: "A", mode: "agent", selectedModel: "api::model-A", runningConvIds: ["A"], personas: [], activePersonaId: "default",
  turns: [{ role: "user", text: "Review it" }, { role: "assistant", startedAt: 1, blocks: [
    { kind: "tool", callId: "t1", name: "Task", status: "completed", subStatus: status, input: { description: "Review the README", prompt: "Check it" } },
    { kind: "tool", callId: "t2", name: "Task", status: "completed", subStatus: "finished", input: { description: "Old helper", prompt: "x" } },
  ] }],
});
const job = { id: "sh1", title: "npm run dev", command: "npm run dev", startedAt: 1 };

describe("running tasks above the composer", () => {
  it("counts what is still working and lists it once expanded", () => {
    withTasks("running");
    expect(header()?.textContent).toContain("1 task running");
    act(() => header()!.click());
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain("Review the README");
    expect(rows()[0]).toContain("Subagent");
  });

  it("shows nothing once every task has finished", () => {
    withTasks("finished");
    expect(header()).toBeNull();
  });

  it("streams a background command's output only while it is open", () => {
    withTasks("finished");
    message({ type: "workflowState", queues: {}, goals: {}, background: { A: [job] } });
    expect(header()?.textContent).toContain("1 task running");
    act(() => header()!.click());
    expect(vscode.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "watchBackground" }));
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Output of npm run dev"]')!.click());
    expect(vscode.postMessage).toHaveBeenCalledWith({ type: "watchBackground", convId: "A", id: "sh1" });
    message({ type: "backgroundOutput", convId: "A", id: "sh1", text: "ready on :3000", done: false });
    expect(container.querySelector(".tasks-output")?.textContent).toBe("ready on :3000");
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Output of npm run dev"]')!.click());
    expect(vscode.postMessage).toHaveBeenCalledWith({ type: "unwatchBackground" });
    expect(container.querySelector(".tasks-output")).toBeNull();
  });

  it("drops commands whose process exited while the run is still going instead of letting them pile up", () => {
    const snapshot = (callId: string, name: string, jobId: string) => ({ kind: "tool", callId, name, status: "completed", input: { command: `install ${jobId}` }, outcome: { status: "running", processStatus: "running", jobId } });
    message({
      type: "initialState", activeId: "A", mode: "agent", selectedModel: "api::model-A", runningConvIds: ["A"], personas: [], activePersonaId: "default",
      turns: [{ role: "user", text: "Train it" }, { role: "assistant", startedAt: 1, blocks: [snapshot("c1", "Shell", "sh1"), snapshot("c2", "AwaitShell", "sh1"), snapshot("c3", "Shell", "sh2"), snapshot("c4", "Shell", "sh3")] }],
    });
    // Nothing reported yet: the snapshots are all there is.
    expect(header()?.textContent).toContain("4 tasks running");
    act(() => header()!.click());
    expect(rows()).toHaveLength(4);
    // The host says only sh3's process is alive: the other three exited after their calls returned.
    message({ type: "workflowState", queues: {}, goals: {}, liveShells: { A: ["sh3"] } });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain("install sh3");
    message({ type: "workflowState", queues: {}, goals: {}, liveShells: {} });
    expect(header()).toBeNull();
  });

  it("stops a background command from its row", () => {
    withTasks("finished");
    message({ type: "workflowState", queues: {}, goals: {}, background: { A: [job] } });
    act(() => header()!.click());
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Stop background command: npm run dev"]')!.click());
    expect(vscode.postMessage).toHaveBeenCalledWith({ type: "stopBackground", convId: "A", id: "sh1" });
  });
});
