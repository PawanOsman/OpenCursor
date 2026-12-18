/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// What <App> hands to the desktop window frame while a reply streams: only the chat and the session may change from
// one frame to the next, so the memoised parts of the frame (sidebar, chrome, title row) have nothing to render.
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
let layoutRenders = 0;
const ui: DesktopUi = {
  Layout: (props) => { layoutProps = props; layoutRenders++; return <div data-testid="layout">{props.titleMenu}{props.chat}</div>; },
  EnvPills: () => <div data-testid="env-pills" />,
};

async function mount() {
  vi.resetModules();
  document.documentElement.dataset.host = "desktop";
  const { App } = await import("./App");
  await act(async () => root.render(<App desktop={{ environment: { workspace: "C:\\proj", branch: "main" }, onChooseFolder: vi.fn(), ui }} />));
}
function message(data: unknown) { act(() => window.dispatchEvent(new MessageEvent("message", { data }))); }
const event = (ev: unknown) => message({ type: "agentEvent", convId: "A", event: ev });
const HISTORY = [
  { role: "user", text: "Task A" },
  { role: "assistant", startedAt: 1, endedAt: 2, durationMs: 1, blocks: [{ kind: "text", text: "Done with A." }, { kind: "tool", callId: "c1", name: "Read", input: { path: "a.ts" }, status: "completed", result: "contents" }] },
];
/** As the host sends it: the same content in new objects. */
const sent = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
function initial() {
  message({ type: "initialState", activeId: "A", mode: "ask", selectedModel: "api::model-A", turns: sent(HISTORY), personas: [], activePersonaId: "default", hasProviders: true, runningConvIds: [], uiPrefs: { motion: "reduced" } });
  message({ type: "conversations", list: [{ id: "A", title: "Task A", updatedAt: 1 }], activeId: "A", runningConvIds: [] });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  layoutProps = undefined;
  layoutRenders = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount()); container.remove();
  delete document.documentElement.dataset.host;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("streamed frames and the desktop frame", () => {
  it("changes only the chat and the session between frames of a running reply", async () => {
    await mount();
    initial();
    message({ type: "runStarted", convId: "A", turns: [...sent(HISTORY), { role: "user", text: "next" }] });
    event({ type: "tool-call-started", callId: "c2", name: "Shell" });
    const before = layoutProps!;
    const rendersBefore = layoutRenders;
    // Events that paint at once, so each is one frame.
    event({ type: "tool-call-completed", callId: "c2", result: "ok" });
    event({ type: "tool-call-started", callId: "c3", name: "Shell" });
    const after = layoutProps!;
    expect(layoutRenders).toBeGreaterThan(rendersBefore);
    expect(after.session.turns).not.toBe(before.session.turns);
    const changed = (Object.keys(after) as (keyof DesktopLayoutProps)[]).filter(key => after[key] !== before[key]);
    expect(changed.sort()).toEqual(["chat", "session"]);
    // Inside the session, everything but the transcript is the same too.
    const sessionChanged = (Object.keys(after.session) as (keyof DesktopLayoutProps["session"])[]).filter(key => after.session[key] !== before.session[key]);
    expect(sessionChanged).toEqual(["turns"]);
  });

  it("keeps the turn objects on screen when a run starts with the whole transcript", async () => {
    await mount();
    initial();
    const shown = layoutProps!.session.turns;
    expect(shown).toHaveLength(2);
    message({ type: "runStarted", convId: "A", turns: [...sent(HISTORY), { role: "user", text: "next" }] });
    const now = layoutProps!.session.turns;
    expect(now[0]).toBe(shown[0]);
    expect(now[1]).toBe(shown[1]);
    expect(now[2]).toMatchObject({ role: "user", text: "next" });
    // The run's own (empty) assistant turn follows.
    expect(now[3]).toMatchObject({ role: "assistant", blocks: [] });
  });

  it("takes the host's turn where it differs from the one on screen", async () => {
    await mount();
    initial();
    const shown = layoutProps!.session.turns;
    const edited = sent(HISTORY);
    (edited[1] as { blocks: { text?: string }[] }).blocks[0].text = "Done with B.";
    message({ type: "runStarted", convId: "A", turns: [...edited, { role: "user", text: "next" }] });
    const now = layoutProps!.session.turns;
    expect(now[0]).toBe(shown[0]);
    expect(now[1]).not.toBe(shown[1]);
    expect(now[1]).toMatchObject({ blocks: [{ text: "Done with B." }, { callId: "c1" }] });
  });
});
