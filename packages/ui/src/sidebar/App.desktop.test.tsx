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
vi.mock("./components/Composer", () => ({
  KIND_SVG: {}, applyFileIconTo: vi.fn(),
  Composer: () => <div data-testid="composer" />,
}));

let root: Root, container: HTMLDivElement;
let layoutProps: DesktopLayoutProps | undefined;
let post: ReturnType<typeof vi.fn>;
const ui: DesktopUi = {
  Layout: (props) => { layoutProps = props; return <div data-testid="layout"><div data-testid="title">{props.title}</div>{props.titleMenu}{props.chat}</div>; },
  EnvPills: () => <div data-testid="env-pills" />,
};

async function mount(desktop: boolean) {
  vi.resetModules();
  if (desktop) document.documentElement.dataset.host = "desktop"; else delete document.documentElement.dataset.host;
  const { App } = await import("./App");
  post = ((await import("../shared/vscode")).vscode.postMessage) as unknown as ReturnType<typeof vi.fn>;
  await act(async () => root.render(desktop
    ? <App desktop={{ environment: { workspace: "C:\\proj", branch: "main" }, onChooseFolder: vi.fn(), ui }} />
    : <App />));
}
function message(data: unknown) { act(() => window.dispatchEvent(new MessageEvent("message", { data }))); }
function initial(extra: Record<string, unknown> = {}) {
  message({ type: "initialState", activeId: "A", mode: "ask", selectedModel: "api::model-A", turns: [{ role: "user", text: "Task A" }], personas: [], activePersonaId: "default", hasProviders: true, runningConvIds: [], uiPrefs: { motion: "reduced" }, ...extra });
  message({ type: "conversations", list: extra.conversations ?? [{ id: "A", title: "Task A", updatedAt: 1 }], activeId: extra.activeId === undefined && "activeId" in extra ? undefined : "A", runningConvIds: [] });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  layoutProps = undefined;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount()); container.remove();
  delete document.documentElement.dataset.host;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("desktop layout seam", () => {
  it("renders the injected layout around the chat, without the extension tab bar", async () => {
    await mount(true);
    initial();
    expect(container.querySelector('[data-testid="layout"]')).toBeTruthy();
    expect(container.querySelector(".dk-chat")).toBeTruthy();
    expect(container.querySelector(".chat-header")).toBeNull();
    expect(container.querySelector('[data-testid="composer"]')).toBeTruthy();
    expect(layoutProps?.title).toBe("Task A");
    expect(layoutProps?.environment.branch).toBe("main");
  });

  it("forwards session data and actions for the panes", async () => {
    await mount(true);
    initial({ pendingChanges: [{ path: "C:\\proj\\a.ts", existedBefore: true, added: 2, removed: 1 }] });
    const session = layoutProps!.session;
    expect(session.conversationId).toBe("A");
    expect(session.root).toBe("C:\\proj");
    expect(session.turns).toHaveLength(1);
    session.actions.keepChange("C:\\proj\\a.ts");
    session.actions.stopTask("call-1");
    expect(post).toHaveBeenCalledWith({ type: "acceptChange", path: "C:\\proj\\a.ts" });
    expect(post).toHaveBeenCalledWith({ type: "cancelSubagent", callId: "call-1", reason: "user" });
  });

  it("posts the existing messages for sidebar actions", async () => {
    await mount(true);
    initial();
    act(() => { layoutProps!.onNew(); layoutProps!.onFork("A"); layoutProps!.onArchive("A"); layoutProps!.onDelete("A"); layoutProps!.onExport("A"); layoutProps!.onNewWorktree(); });
    expect(post).toHaveBeenCalledWith({ type: "newConversation" });
    expect(post).toHaveBeenCalledWith({ type: "forkConversation", id: "A" });
    expect(post).toHaveBeenCalledWith({ type: "archiveConversation", id: "A", archived: true });
    expect(post).toHaveBeenCalledWith({ type: "deleteConversation", id: "A" });
    expect(post).toHaveBeenCalledWith({ type: "exportConversation", convId: "A" });
    expect(post).toHaveBeenCalledWith({ type: "createWorktreeConversation" });
  });

  it("routes every settings entry point through openSettings, never a second window", async () => {
    await mount(true);
    initial();
    act(() => { layoutProps!.onSettings(); layoutProps!.onCustomize(); });
    expect(post).toHaveBeenCalledWith({ type: "openSettings" });
    expect(post).toHaveBeenCalledWith({ type: "openSettings", section: "personas" });
  });

  it("shows the environment pills only on a new chat", async () => {
    await mount(true);
    initial({ activeId: undefined, turns: [], conversations: [] });
    expect(container.querySelector('[data-testid="env-pills"]')).toBeTruthy();
    initial();
    expect(container.querySelector('[data-testid="env-pills"]')).toBeNull();
  });

  it("leaves the VS Code layout untouched", async () => {
    await mount(false);
    initial();
    expect(container.querySelector(".chat-header")).toBeTruthy();
    expect(container.querySelector(".dk-chat")).toBeNull();
    expect(container.querySelector('[data-testid="layout"]')).toBeNull();
    expect(container.querySelector('[data-testid="env-pills"]')).toBeNull();
  });
});
