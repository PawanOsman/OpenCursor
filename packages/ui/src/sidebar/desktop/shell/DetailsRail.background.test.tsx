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
import type { DesktopSessionData, DockController } from "../types";
import { DetailsRail } from "./DetailsRail";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

const actions = () => ({ reviewChange: vi.fn(), keepChange: vi.fn(), undoChange: vi.fn(), keepAll: vi.fn(), undoAll: vi.fn(), stopTask: vi.fn(), openSubagent: vi.fn(), stopBackground: vi.fn(), resumeSubagent: vi.fn() });
const controller = { open: vi.fn() } as unknown as DockController;
const render = (session: Partial<DesktopSessionData>) => {
  const data = { conversationId: "c", root: "C:\proj", running: true, turns: [], pendingChanges: [], usedTokens: 0, contextTotal: 1000, actions: actions(), ...session } as DesktopSessionData;
  act(() => root.render(<DetailsRail environment={{ platform: "win32" } as never} session={data} controller={controller} onChooseFolder={vi.fn()} />));
  return data;
};
const subagent = (callId: string, title: string, subStatus: string) => ({
  role: "assistant", blocks: [{ kind: "tool", callId, name: "Task", status: "running", subStatus, input: { description: title, prompt: "go" }, startedAt: Date.now() }],
});

describe("Background tasks card", () => {
  it("says so when nothing runs in the background", () => {
    render({});
    expect(container.textContent).toContain("Background tasks");
    expect(container.textContent).toContain("No background tasks.");
  });

  it("lists running subagents and detached commands, and stops them", () => {
    const data = render({
      turns: [subagent("t1", "Sleep worker A", "running"), subagent("t2", "Sleep worker B", "completed")] as never,
      background: [{ id: "sh_1", title: "Dev server", command: "npm run dev", startedAt: Date.now() - 5000 }],
    });
    expect(container.textContent).toContain("Sleep worker A");
    expect(container.textContent).not.toContain("Sleep worker B");
    expect(container.textContent).toContain("Dev server");
    expect(container.textContent).toContain("2 running");
    container.querySelector<HTMLButtonElement>('button[aria-label="Stop Sleep worker A"]')!.click();
    container.querySelector<HTMLButtonElement>('button[aria-label="Stop Dev server"]')!.click();
    expect(data.actions.stopTask).toHaveBeenCalledWith("t1");
    expect(data.actions.stopBackground).toHaveBeenCalledWith("sh_1");
  });

  it("lists an interrupted subagent with a Resume button, and does not count it as running", () => {
    const data = render({ turns: [subagent("t9", "Index builder", "interrupted")] as never, running: false });
    expect(container.textContent).toContain("Index builder");
    expect(container.textContent).toContain("Interrupted (app restarted)");
    expect(container.textContent).not.toContain("running");
    container.querySelector<HTMLButtonElement>('button[aria-label="Resume Index builder"]')!.click();
    expect(data.actions.resumeSubagent).toHaveBeenCalledWith("t9", "t9");
  });

  const shell = (callId: string, command: string, jobId?: string) => ({
    role: "assistant", blocks: [{ kind: "tool", callId, name: "Shell", status: "running", input: { command }, startedAt: Date.now(), outcome: jobId ? { status: "running", jobId } : undefined }],
  });

  it("shows two jobs with the same command and hides only the one already listed from the transcript", () => {
    render({
      turns: [shell("c1", "npm run dev", "sh_1")] as never,
      background: [
        { id: "sh_1", title: "npm run dev", command: "npm run dev", startedAt: Date.now() },
        { id: "sh_2", title: "npm run dev", command: "npm run dev", startedAt: Date.now() },
      ],
    });
    expect(container.textContent).toContain("2 running");
    expect(container.querySelectorAll('button[aria-label="Stop npm run dev"]').length).toBe(2);
  });
});
