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
  message({ type: "initialState", hasProviders: true, activeId: "A", mode: "agent", selectedModel: "api::model-A", turns: [{ role: "user", text: "Task A" }, { role: "assistant", blocks: [{ kind: "text", text: "Done." }], startedAt: 1, endedAt: 2 }], runningConvIds: [], personas: [], activePersonaId: "default" });
  message({ type: "conversations", list: [{ id: "A", title: "Task A", updatedAt: 2 }], activeId: "A" });
  vi.mocked(vscode.postMessage).mockClear();
});
afterEach(() => { act(() => root.unmount()); container.remove(); delete document.documentElement.dataset.host; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const buttons = () => [...container.querySelectorAll<HTMLButtonElement>(".follow-up-inline .follow-up-btn")];

describe("follow-up offer", () => {
  it("shows the question with its two options and sends the pressed option's message", () => {
    message({ type: "followUps", convId: "A", question: offer, suggestedPrompt: null });
    expect(container.querySelector(".follow-up-inline .follow-up-text")?.textContent).toBe(offer.text);
    expect(buttons().map((b) => b.textContent)).toEqual(["Run tests", "Not now"]);
    act(() => buttons()[0].click());
    expect(vscode.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "sendMessage", convId: "A", text: "Yes, run the full test suite and fix what fails." }));
    // The offer is used up once an answer goes out.
    expect(buttons()).toHaveLength(0);
  });

  it("hands the suggested prompt to the composer and drops it when the host clears it", () => {
    message({ type: "followUps", convId: "A", question: null, suggestedPrompt: "Add a test for the empty input case" });
    expect(composerProps.suggestedPrompt).toBe("Add a test for the empty input case");
    expect(buttons()).toHaveLength(0);
    message({ type: "followUps", convId: "A", question: null, suggestedPrompt: null });
    expect(composerProps.suggestedPrompt).toBeUndefined();
  });

  it("keeps an offer for another conversation out of this one", () => {
    message({ type: "followUps", convId: "B", question: offer, suggestedPrompt: "Next" });
    expect(buttons()).toHaveLength(0);
    expect(composerProps.suggestedPrompt).toBeUndefined();
  });

  it("keeps the open conversation's messages when a session list leaves it out", () => {
    expect(container.querySelector(".chat-messages")?.textContent).toContain("Done.");
    // At startup the list arrives in parts while the other folders load.
    message({ type: "conversations", list: [{ id: "B", title: "Other", updatedAt: 1 }], activeId: "A" });
    message({ type: "conversations", list: [{ id: "A", title: "Task A", updatedAt: 2 }, { id: "B", title: "Other", updatedAt: 1 }], activeId: "A" });
    expect(container.querySelector(".chat-messages")?.textContent).toContain("Done.");
  });
});
