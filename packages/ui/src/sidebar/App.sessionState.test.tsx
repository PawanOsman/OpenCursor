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
import type { SessionStateView } from "@opencursor/core/shared/sessionSettings";
import { view } from "./sessionViewFixtures";

vi.mock("../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));
// The composer is replaced by a probe that prints what App feeds it and exposes the callbacks App provides.
vi.mock("./components/Composer", () => ({
  KIND_SVG: {}, applyFileIconTo: vi.fn(),
  Composer: (props: any) => <div data-testid="composer" data-mode={props.mode} data-model={props.selectedModel}
    data-teams={(props.activeTeamIds ?? []).join(",")} data-has-state={props.sessionState ? "yes" : "no"}
    data-computer={props.sessionState ? String(props.sessionState.computer.enabled) : ""}
    data-approval={props.sessionState?.agentApproval ?? ""} data-computer-approval={props.sessionState?.computer.approval ?? ""}
    data-effort={props.modelList.find((m: any) => m.id === "m1")?.options.find((o: any) => o.key === "effort")?.value ?? ""}
    data-unavailable={props.modelUnavailable ?? ""} data-status={props.modelsStatus ? JSON.stringify(props.modelsStatus) : ""}
    ref={() => { (globalThis as any).__modelLists?.push(props.modelList); }}>
    <button data-testid="mode-plan" onClick={() => props.onMode("plan")} />
    <button data-testid="model-m2" onClick={() => props.onSelectModel("m2")} />
    <button data-testid="teams" onClick={() => props.onTeams(["t1"])} />
    <button data-testid="effort" onClick={() => props.onSaveModelOptions("m1", [{ key: "effort", label: "Effort", type: "select", values: ["low", "high"], value: "high" }])} />
    <button data-testid="effort-reset" onClick={() => props.onResetModelOptions("m1")} />
    <button data-testid="computer-on" onClick={() => props.onSessionSetting?.({ computerEnabled: true })} />
    <button data-testid="approval-allow" onClick={() => props.onSessionSetting?.({ agentApproval: "allow" })} />
  </div>,
}));

let root: Root, container: HTMLDivElement;
let post: ReturnType<typeof vi.fn>;
async function mount() {
  vi.resetModules();
  const { App } = await import("./App");
  post = ((await import("../shared/vscode")).vscode.postMessage) as unknown as ReturnType<typeof vi.fn>;
  // vi.restoreAllMocks() no longer clears a plain vi.fn() (vitest 3+), and the mocked module outlives resetModules().
  post.mockClear();
  await act(async () => root.render(<App />));
}
function message(data: unknown) { act(() => window.dispatchEvent(new MessageEvent("message", { data }))); }
const probe = () => container.querySelector<HTMLElement>('[data-testid="composer"]')!;
const press = (id: string) => act(() => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click());
const sent = (type: string) => post.mock.calls.map(([m]) => m).filter((m: any) => m.type === type) as any[];
function initial(over: Record<string, unknown> = {}) {
  message({
    type: "initialState", activeId: "A", mode: "ask", selectedModel: "legacy-model",
    turns: [{ role: "user", text: "Task A" }], personas: [], activePersonaId: "default", hasProviders: true, runningConvIds: [], uiPrefs: { motion: "reduced" }, ...over,
  });
  message({ type: "conversations", list: [{ id: "A", title: "A", updatedAt: 2 }, { id: "B", title: "B", updatedAt: 1 }], activeId: "A", runningConvIds: [] });
}
const state = (over: Partial<SessionStateView> = {}, computer: Partial<SessionStateView["computer"]> = {}) => view(over, computer);
function load(activeId: string | undefined) { message({ type: "loadConversation", activeId, turns: activeId ? [{ role: "user", text: `Task ${activeId}` }] : [] }); }

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("session state restore", () => {
  it("shows the session state the host sends for the active session", async () => {
    await mount();
    initial();
    expect(probe().dataset.hasState).toBe("no");
    expect(probe().dataset.model).toBe("legacy-model");
    message({ type: "sessionState", convId: "A", state: state({ convId: "A", started: true, model: "m1", mode: "plan", agentApproval: "review", teamIds: ["x"], modelOptions: { m1: { effort: "high" } } }, { enabled: true, effective: true, approval: "auto" }) });
    expect(probe().dataset).toMatchObject({ hasState: "yes", model: "m1", mode: "plan", approval: "review", computer: "true", computerApproval: "auto", teams: "x" });
  });

  it("overlays the session's model option values on the global model list", async () => {
    await mount();
    initial();
    message({ type: "modelsFetched", models: ["m1"], modelList: [{ id: "m1", name: "M1", kind: "openai", options: [{ key: "effort", label: "Effort", type: "select", values: ["low", "high"], value: "low" }] }] });
    expect(probe().dataset.effort).toBe("low");
    message({ type: "sessionState", convId: "A", state: state({ convId: "A", started: true, modelOptions: { m1: { effort: "high" } } }) });
    expect(probe().dataset.effort).toBe("high");
    message({ type: "sessionState", convId: "A", state: state({ convId: "A", started: true }) });
    expect(probe().dataset.effort).toBe("low");
  });

  it("ignores the state of a session that is not on screen but keeps it for the switch", async () => {
    await mount();
    initial();
    message({ type: "sessionState", convId: "A", state: state({ convId: "A", model: "mA", mode: "agent" }) });
    message({ type: "sessionState", convId: "B", state: state({ convId: "B", model: "mB", mode: "debug" }, { enabled: true, effective: true }) });
    expect(probe().dataset).toMatchObject({ model: "mA", mode: "agent", computer: "false" });
    // Switching paints B from the cache in the same update as the transcript, before the host answers again.
    load("B");
    expect(probe().dataset).toMatchObject({ model: "mB", mode: "debug", computer: "true" });
    load("A");
    expect(probe().dataset).toMatchObject({ model: "mA", mode: "agent", computer: "false" });
  });

  it("reconciles the cached paint with the authoritative state", async () => {
    await mount();
    initial();
    message({ type: "sessionState", convId: "B", state: state({ convId: "B", model: "stale" }) });
    load("B");
    message({ type: "sessionState", convId: "B", state: state({ convId: "B", model: "fresh" }) });
    expect(probe().dataset.model).toBe("fresh");
  });

  it("shows the new-session defaults on a new chat and keeps them apart from started sessions", async () => {
    await mount();
    initial();
    message({ type: "sessionState", convId: "A", state: state({ convId: "A", started: true, model: "mA" }) });
    load(undefined);
    message({ type: "sessionState", state: state({ model: "default-model", mode: "plan" }, { enabled: true, effective: true, approval: "new-apps" }) });
    expect(probe().dataset).toMatchObject({ model: "default-model", mode: "plan", computer: "true", computerApproval: "new-apps" });
    load("A");
    expect(probe().dataset).toMatchObject({ model: "mA", computer: "false" });
  });

  it("applies state delivered with a folder switch or restart (initialState) from the cache of the new active id", async () => {
    await mount();
    initial({ activeId: "A" });
    message({ type: "sessionState", convId: "A", state: state({ convId: "A", model: "mA" }) });
    initial({ activeId: undefined, turns: [] });
    message({ type: "sessionState", state: state({ model: "fresh-default" }) });
    expect(probe().dataset.model).toBe("fresh-default");
  });

  it("moves the new-chat state to the real session id when the first message creates it", async () => {
    await mount();
    initial({ activeId: undefined, turns: [] });
    message({ type: "sessionState", state: state({ model: "mNew" }, { enabled: true, effective: true }) });
    message({ type: "requestAccepted", requestId: "r", convId: "C", created: true });
    expect(probe().dataset.model).toBe("mNew");
    // A later blank chat does not inherit the cached started copy by id.
    load("C");
    expect(probe().dataset.computer).toBe("true");
  });
});

describe("session edits", () => {
  it("posts setSessionSetting for the active session and updates optimistically", async () => {
    await mount();
    initial();
    message({ type: "sessionState", convId: "A", state: state({ convId: "A", started: true }) });
    press("mode-plan");
    press("model-m2");
    press("teams");
    press("computer-on");
    press("approval-allow");
    expect(sent("setSessionSetting").map((m) => [m.convId, m.patch])).toEqual([
      ["A", { mode: "plan" }], ["A", { model: "m2" }], ["A", { teamIds: ["t1"] }], ["A", { computerEnabled: true }], ["A", { agentApproval: "allow" }],
    ]);
    expect(probe().dataset).toMatchObject({ mode: "plan", model: "m2", teams: "t1", computer: "true", approval: "allow" });
    // No legacy messages once the host speaks the session protocol.
    expect(sent("setMode")).toEqual([]); expect(sent("selectModel")).toEqual([]); expect(sent("setActiveTeams")).toEqual([]);
  });

  it("targets the new session with a null convId", async () => {
    await mount();
    initial({ activeId: undefined, turns: [] });
    message({ type: "sessionState", state: state() });
    press("model-m2");
    expect(sent("setSessionSetting")[0]).toMatchObject({ convId: null, patch: { model: "m2" } });
  });

  it("saves model options as a session overlay and resets them", async () => {
    await mount();
    initial();
    message({ type: "modelsFetched", models: ["m1"], modelList: [{ id: "m1", name: "M1", kind: "openai", options: [{ key: "effort", label: "Effort", type: "select", values: ["low", "high"], value: "low" }] }] });
    message({ type: "sessionState", convId: "A", state: state({ convId: "A", started: true }) });
    press("effort");
    expect(sent("setSessionSetting")[0].patch).toEqual({ modelOptions: { modelId: "m1", values: { effort: "high" } } });
    expect(sent("saveModelOptions")).toEqual([]);
    expect(probe().dataset.effort).toBe("high");
    press("effort-reset");
    // The reset names the conversation the composer belongs to; the host resets only that session's overrides.
    expect(sent("resetModelOptions")).toEqual([{ type: "resetModelOptions", modelId: "m1", convId: "A" }]);
    expect(probe().dataset.effort).toBe("low");
  });

  it("does not mirror agent mode-changed events to the host once it owns session state", async () => {
    await mount();
    initial();
    message({ type: "sessionState", convId: "A", state: state({ convId: "A", started: true }) });
    message({ type: "agentEvent", convId: "A", event: { type: "mode-changed", mode: "agent" } });
    expect(probe().dataset.mode).toBe("agent");
    expect(sent("setMode")).toEqual([]);
    expect(sent("setSessionSetting")).toEqual([]);
  });
});

describe("older host without session state", () => {
  it("keeps the legacy messages", async () => {
    await mount();
    initial();
    press("mode-plan");
    press("model-m2");
    press("teams");
    press("effort");
    expect(sent("setMode")).toEqual([{ type: "setMode", mode: "plan" }]);
    expect(sent("selectModel")).toEqual([{ type: "selectModel", model: "m2" }]);
    expect(sent("setActiveTeams")).toEqual([{ type: "setActiveTeams", teamIds: ["t1"] }]);
    expect(sent("saveModelOptions")).toHaveLength(1);
    expect(sent("setSessionSetting")).toEqual([]);
    message({ type: "agentEvent", convId: "A", event: { type: "mode-changed", mode: "agent" } });
    expect(sent("setMode")).toHaveLength(2);
  });
});

describe("persona per session", () => {
  const personas = [{ id: "default", name: "Default", description: "d" }, { id: "reviewer", name: "Reviewer", description: "r" }];
  const personaSelect = () => container.querySelector<HTMLElement>('[aria-label="Persona"]')!;
  const personaText = () => personaSelect().textContent;

  it("picking a persona in a new chat is a session edit sent for the new session and shown straight away", async () => {
    await mount();
    initial({ activeId: undefined, turns: [], personas });
    message({ type: "sessionState", convId: undefined, state: state({ personaId: "default" }) });
    expect(personaText()).toContain("Default");
    act(() => personaSelect().click());
    act(() => ([...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === "Reviewer"))!.click());
    expect(sent("setSessionSetting")[sent("setSessionSetting").length - 1]).toMatchObject({ convId: null, patch: { personaId: "reviewer" } });
    expect(sent("setPersona")).toHaveLength(0);
    expect(personaText()).toContain("Reviewer");
  });

  it("restores the persona the host sends for the new session (the default set by an earlier session)", async () => {
    await mount();
    initial({ activeId: undefined, turns: [], personas });
    message({ type: "sessionState", convId: undefined, state: state({ personaId: "reviewer" }) });
    expect(personaText()).toContain("Reviewer");
  });
});

describe("model list freshness", () => {
  const list = [{ id: "popular:openai::m1", name: "M1", kind: "openai", providerId: "popular:openai", providerName: "OpenAI", options: [] }];
  afterEach(() => { delete (globalThis as any).__modelLists; });

  it("forwards the host's source status and keeps the same list when an identical payload arrives", async () => {
    await mount();
    initial();
    const status = { refreshing: true, sources: [{ scope: "popular:openai", providerId: "popular:openai", providerName: "OpenAI", status: "stale", error: "HTTP 503" }] };
    (globalThis as any).__modelLists = [];
    message({ type: "modelsFetched", models: ["popular:openai::m1"], modelList: list, status });
    expect(JSON.parse(probe().dataset.status!)).toEqual(status);
    const shown = (globalThis as any).__modelLists.at(-1);
    expect(shown).toHaveLength(1);
    message({ type: "modelsFetched", models: ["popular:openai::m1"], modelList: structuredClone(list), status: structuredClone(status) });
    // Nothing changed, so the composer keeps the same list object (no picker re-render).
    expect((globalThis as any).__modelLists.at(-1)).toBe(shown);
    message({ type: "modelsFetched", models: ["popular:openai::m1"], modelList: list, status: { refreshing: false, sources: [] } });
    expect(JSON.parse(probe().dataset.status!)).toEqual({ refreshing: false, sources: [] });
  });

  it("carries the session's unavailable model to the composer", async () => {
    await mount();
    initial();
    message({ type: "sessionState", convId: "A", state: { ...state({ convId: "A", started: true, model: "popular:openai::m1" }), modelUnavailable: "popular:openai::gone" } });
    expect(probe().dataset).toMatchObject({ model: "popular:openai::m1", unavailable: "popular:openai::gone" });
    message({ type: "sessionState", convId: "A", state: state({ convId: "A", started: true, model: "popular:openai::m1" }) });
    expect(probe().dataset.unavailable).toBe("");
  });
});
