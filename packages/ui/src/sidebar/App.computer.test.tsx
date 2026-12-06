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
const JPEG = "data:image/jpeg;base64,/9j/AAAA";

async function mount() {
  vi.resetModules();
  const { App } = await import("./App");
  post = ((await import("../shared/vscode")).vscode.postMessage) as unknown as ReturnType<typeof vi.fn>;
  await act(async () => root.render(<App />));
}
function message(data: unknown) { act(() => window.dispatchEvent(new MessageEvent("message", { data }))); }
const computerBlock = (callId: string, status = "completed", shots = [{ dataUrl: JPEG, width: 640, height: 360, label: `Shot ${callId}` }]) =>
  ({ kind: "tool", callId, name: "Computer", status, input: { action: "left_click", coordinate: [1, 2] }, result: "ok", shots });
function initial(blocks: unknown[]) {
  message({
    type: "initialState", activeId: "A", mode: "agent", selectedModel: "api::model-A",
    turns: [{ role: "user", text: "Use the computer" }, { role: "assistant", blocks }],
    personas: [], activePersonaId: "default", hasProviders: true, runningConvIds: [], uiPrefs: { motion: "reduced" },
  });
  message({ type: "conversations", list: [{ id: "A", title: "Task A", updatedAt: 1 }], activeId: "A", runningConvIds: [] });
}
function request(over: Record<string, unknown> = {}) {
  return { requestId: "r1", convId: "A", callId: "call-1", toolName: "Computer", actionType: "computer", subject: "Click", detail: "Click (1, 2) in Notepad", ...over };
}
const resolved = () => post.mock.calls.map(([m]) => m).filter((m: any) => m.type === "resolveApproval") as any[];
const click = (el: Element | null | undefined) => { expect(el).toBeTruthy(); act(() => (el as HTMLElement).click()); };
const button = (text: string, scope: ParentNode = container) => [...scope.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("computer tool transcript", () => {
  it("expands only the newest screenshot of the conversation", async () => {
    await mount();
    initial([computerBlock("old"), { kind: "text", text: "next" }, computerBlock("new")]);
    // Finished work is folded under "Worked"; the screenshots live inside it.
    click(container.querySelector(".working-head"));
    const heads = [...container.querySelectorAll<HTMLButtonElement>(".computer-shots-head")];
    expect(heads.map((h) => h.textContent)).toEqual(["Shot old", "Shot new"]);
    expect(heads.map((h) => h.getAttribute("aria-expanded"))).toEqual(["false", "true"]);
  });
});

describe("computer approval card", () => {
  it("offers Approve / Reject and the computer-specific menu instead of the generic policy entries", async () => {
    await mount();
    initial([computerBlock("call-1", "running", [])]);
    message({ type: "approvalRequest", convId: "A", request: request({ suggestion: "should-be-hidden" }) });
    const card = container.querySelector(".approval-card")!;
    expect(card.querySelector(".ap-title")?.textContent).toBe("Computer control needs approval");
    click(card.querySelector(".ap-arrow"));
    const items = [...card.querySelectorAll(".ap-menu-item")].map((i) => i.textContent?.trim());
    expect(items).toEqual(["Only ask for new apps", "Computer use settings…"]);
    expect(card.querySelector(".ap-menu")?.textContent).not.toMatch(/Run everything|Always allow|Auto review/);
  });

  it("'Only ask for new apps' approves and switches the mode; Approve and Reject resolve plainly", async () => {
    await mount();
    initial([computerBlock("call-1", "running", [])]);
    message({ type: "approvalRequest", convId: "A", request: request() });
    click(container.querySelector(".ap-arrow"));
    click(button("Only ask for new apps"));
    expect(resolved().pop()).toEqual({ type: "resolveApproval", requestId: "r1", approve: true, setComputerApproval: "new-apps" });
    click(button("Approve"));
    expect(resolved().pop()).toEqual({ type: "resolveApproval", requestId: "r1", approve: true });
    click(button("Reject"));
    expect(resolved().pop()).toEqual({ type: "resolveApproval", requestId: "r1", approve: false });
  });

  it("opens the Computer use settings section from the menu", async () => {
    await mount();
    initial([computerBlock("call-1", "running", [])]);
    message({ type: "approvalRequest", convId: "A", request: request() });
    click(container.querySelector(".ap-arrow"));
    click(button("Computer use settings…"));
    expect(post).toHaveBeenCalledWith({ type: "openSettings", section: "computer" });
  });

  it("keeps the generic menu for other action types", async () => {
    await mount();
    initial([{ kind: "tool", callId: "call-1", name: "Shell", status: "running", input: { command: "ls" } }]);
    message({ type: "approvalRequest", convId: "A", request: request({ toolName: "Shell", actionType: "shell", suggestion: "ls" }) });
    click(container.querySelector(".ap-arrow"));
    expect(container.querySelector(".ap-menu")?.textContent).toMatch(/Run everything/);
  });
});

describe("computer consent card", () => {
  it("session consent: allow for this chat or deny, with no 'always' option", async () => {
    await mount();
    initial([computerBlock("call-1", "running", [])]);
    message({ type: "approvalRequest", convId: "A", request: request({ consent: { kind: "session", app: "", title: "" } }) });
    const card = container.querySelector(".approval-card")!;
    expect(card.querySelector(".ap-title")?.textContent).toBe("Allow screen access for this chat?");
    expect([...card.querySelectorAll("button")].map((b) => b.textContent?.trim())).toEqual(["Allow for this chat", "Deny"]);
    click(button("Allow for this chat", card));
    expect(resolved().pop()).toEqual({ type: "resolveApproval", requestId: "r1", approve: true });
    click(button("Deny", card));
    expect(resolved().pop()).toEqual({ type: "resolveApproval", requestId: "r1", approve: false });
  });

  it("action consent: names the action, offers only Allow once and Deny", async () => {
    await mount();
    initial([computerBlock("call-1", "running", [])]);
    message({ type: "approvalRequest", convId: "A", request: request({ detail: 'The "read_clipboard" action is set to ask first in Settings > Computer use.', consent: { kind: "action", app: "", title: "" } }) });
    const card = container.querySelector(".approval-card")!;
    expect(card.querySelector(".ap-title")?.textContent).toBe("Allow read clipboard?");
    expect(card.querySelector(".ap-detail")?.textContent).toMatch(/set to ask first/);
    expect([...card.querySelectorAll("button")].map((b) => b.textContent?.trim())).toEqual(["Allow once", "Deny"]);
    click(button("Allow once", card));
    expect(resolved().pop()).toEqual({ type: "resolveApproval", requestId: "r1", approve: true });
  });

  it("app consent: allow once, always allow the app (allow-list pattern), or deny", async () => {
    await mount();
    initial([computerBlock("call-1", "running", [])]);
    message({ type: "approvalRequest", convId: "A", request: request({ consent: { kind: "app", app: "notepad.exe", title: "Untitled - Notepad" } }) });
    const card = container.querySelector(".approval-card")!;
    expect(card.querySelector(".ap-title")?.textContent).toBe("Allow control of notepad.exe?");
    expect(card.querySelector(".ap-detail")?.textContent).toBe("notepad.exe - Untitled - Notepad");
    click(button("Allow for this chat", card));
    expect(resolved().pop()).toMatchObject({ approve: true });
    click(card.querySelector(".allow-always"));
    expect(resolved().pop()).toEqual({ type: "resolveApproval", requestId: "r1", approve: true, pattern: "notepad.exe", addPattern: "allow" });
    click(button("Deny", card));
    expect(resolved().pop()).toMatchObject({ approve: false });
  });
});
