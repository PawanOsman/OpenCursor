/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarProvider } from "./sidebarProvider";
import { ConversationStore } from "../stores/conversationStore";
import { runAgent } from "../agent/loop";
import { DEFAULT_APPROVAL, evaluateApproval, type ApprovalPolicy } from "../agent/approvalPolicy";
import { MODEL_CATALOG } from "../stores/featureStore";
import { setComputerHost } from "../agent/computer/registry";
import { getComputerRun, resetComputerRuns } from "../agent/computer/runState";
import { FakeComputerHost } from "../agent/computer/fakeHost";
import { DEFAULT_COMPUTER_USE, type ComputerConsentRequest, type ComputerUseConfig } from "../agent/computer/types";
import type { Turn, ToolBlock } from "../shared/turns";
import * as vscode from "vscode";

vi.mock("vscode", () => ({ env: { appName: "Visual Studio Code" }, window: { showWarningMessage: vi.fn(), showErrorMessage: vi.fn(), state: { focused: true } }, commands: { executeCommand: vi.fn() } }));
vi.mock("../agent/loop", () => ({ runAgent: vi.fn() }));
vi.mock("../agent/provider", () => ({ generateTitle: vi.fn(), listModels: vi.fn() }));
vi.mock("../stores/featureStore", () => ({ MODEL_CATALOG: [], optionsToParams: () => ({}), kindMatches: (a: string, b: string) => a === b, providerEnabled: (p: any) => p.enabled !== false }));
vi.mock("../agent/llamacpp", () => ({ ensureLoaded: vi.fn(), serverUrlFor: () => "http://local" }));
vi.mock("../agent/ollama", () => ({ ollamaOpenAIBase: () => "http://ollama" }));
vi.mock("../agent/oauth", () => ({ isConnected: vi.fn(() => true), OAUTH_LABEL: { codex: "Codex" } }));
vi.mock("../stores/usageStore", () => ({ recordUsage: vi.fn() }));
vi.mock("../integrations/hooksRunner", () => ({ runHooks: vi.fn(), runBlockingHooks: vi.fn(async () => undefined) }));
vi.mock("../context/workspaceUtils", () => ({ getWorkspaceRoot: () => "/workspace", findWorkspaceRoot: () => "/workspace", safePath: (p: string) => p, withWorkspaceRoot: (_root: string | undefined, work: () => unknown) => work() }));
vi.mock("../agent/personas", async (importOriginal) => await importOriginal());
vi.mock("../stores/pendingChanges", () => ({ pendingChanges: { rejectAll: vi.fn(), rejectAllSettled: vi.fn(async () => ({ reverted: [], failed: [] })), discardScope: vi.fn(async () => 0), list: vi.fn(() => []), get: vi.fn(), has: vi.fn(() => false) } }));
vi.mock("./fileIcons", () => ({}));
vi.mock("../context/mentions", () => ({ resolveMentions: vi.fn(), invalidateMentionCaches: vi.fn() }));
vi.mock("../logging", () => ({ getLog: () => ({ appendLine: vi.fn() }), logError: vi.fn() }));

function memento() {
  const values = new Map<string, any>();
  return {
    get: (key: string, fallback?: any) => values.has(key) ? structuredClone(values.get(key)) : fallback,
    update: async (key: string, value: any) => { if (value === undefined) values.delete(key); else values.set(key, structuredClone(value)); },
  };
}

async function fixture(computerUse: Partial<ComputerUseConfig> = {}) {
  const context = { globalState: memento(), workspaceState: memento() };
  const store = new ConversationStore(context as any);
  const a = await store.create();
  const features: any = {
    providers: [{ id: "api", kind: "anthropic", enabled: true, baseUrl: "https://api.example.test" }], llamacppModels: [], autoGenerateTitles: false, hooks: [], subagents: [],
    approvalPolicy: structuredClone(DEFAULT_APPROVAL), maxAgentSteps: 10, computerUse: { ...DEFAULT_COMPUTER_USE, enabled: true, ...computerUse },
  };
  const set = vi.fn(async (patch: any) => { Object.assign(features, patch); });
  const host = new SidebarProvider(context as any, { getSettings: () => ({ model: "api::claude-sonnet-5-5", maxResponseLength: 0 }), getProviderKey: async () => "k" } as any, { get: () => features, set, allModels: () => [], optionsFor: () => [] } as any) as any;
  host._activeId = a.id;
  host._view = { webview: { postMessage: vi.fn() } };
  host._sendConversations = vi.fn();
  host._personaPromptFor = () => "test prompt";
  host._contextTokensFor = () => 8000;
  host._modelsForProvider = () => [];
  return { host, store, a, features, set };
}
function session() {
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => { resolveDone = resolve; });
  return { abort: new AbortController(), pendingApprovals: new Map(), pendingQuestions: new Map(), subagentAborts: new Map(), turns: [], history: [], contextState: {}, done, resolveDone };
}
const posts = (host: any, type: string) => host._view.webview.postMessage.mock.calls.map(([m]: any) => m).filter((m: any) => m.type === type);
const sessionRequest: ComputerConsentRequest = { kind: "session", app: "", title: "", detail: "The assistant wants to see your screen." };
const appRequest: ComputerConsentRequest = { kind: "app", app: "notepad.exe", title: "Untitled - Notepad", detail: "Allow control of notepad.exe?" };

let fake: FakeComputerHost;
beforeEach(() => {
  vi.clearAllMocks();
  MODEL_CATALOG.length = 0;
  fake = new FakeComputerHost();
  setComputerHost(fake);
});
afterEach(() => { setComputerHost(undefined); resetComputerRuns(); Object.assign(vscode.env, { desktop: false }); });

describe("computer approval policy overlay", () => {
  it.each([["ask", "ask"], ["new-apps", "allow"], ["auto", "allow"]] as const)("computerUse.approval %s asks %s for input actions", async (approval, expected) => {
    const { host } = await fixture({ approval });
    const policy: ApprovalPolicy = host._approvalPolicy();
    expect(policy.computer).toEqual({ mode: expected, allowlist: [], denylist: [] });
    expect(evaluateApproval(policy, "Computer", { action: "left_click", coordinate: [1, 1] })).toBe(expected);
    expect(evaluateApproval(policy, "Computer", { action: "screenshot" })).toBe("allow");
  });
  it("ignores a stored computer rule and a missing computerUse setting", async () => {
    const { host, features } = await fixture({ approval: "auto" });
    features.approvalPolicy.computer = { mode: "deny", allowlist: [], denylist: ["*"] };
    expect(host._approvalPolicy().computer.mode).toBe("allow");
    delete features.computerUse;
    expect(host._approvalPolicy().computer.mode).toBe("ask");
  });
  it("the Ask/Review/Allow presets never switch computer control on and no longer touch the global policy", async () => {
    const { host, set, a } = await fixture({ approval: "ask" });
    await host._store.update(a.id, { composer: { startedAt: 1 } });
    await host._setApprovalPreset("allow", a.id);
    expect(set).not.toHaveBeenCalled();
    const policy = host._approvalPolicy(a.id) as ApprovalPolicy;
    expect(policy.shell.mode).toBe("allow");
    expect(policy.computer.mode).toBe("ask");
    expect(host._approvalPolicy().shell.mode).toBe("ask");
  });
});

describe("computer approval cards", () => {
  it("shows the card with the window the action would land in and no reusable pattern", async () => {
    const { host, a } = await fixture({ approval: "ask" });
    const s = session(); host._sessions.set(a.id, s);
    getComputerRun(a.id).view = { viewId: "v1", displayId: "1", origin: { x: 0, y: 0 }, physical: { width: 1920, height: 1080 }, image: { width: 1280, height: 720 }, epoch: 1 };
    const pending = host._approveTool(a.id, s, "Computer", { action: "left_click", coordinate: [412, 300] }, "call-1");
    await vi.waitFor(() => expect(posts(host, "approvalRequest")).toHaveLength(1));
    const request = posts(host, "approvalRequest")[0].request;
    expect(request).toMatchObject({ toolName: "Computer", actionType: "computer", callId: "call-1", detail: "Click (412, 300) in notepad.exe - Untitled - Notepad" });
    expect(request.suggestion).toBeUndefined();
    expect(request.consent).toBeUndefined();
    await host._resolveApproval({ requestId: request.requestId, approve: true });
    expect(await pending).toBe(true);
  });
  it("describes keyboard actions with the foreground window and falls back to the bare label without a host", async () => {
    const { host, a } = await fixture({ approval: "ask" });
    const s = session(); host._sessions.set(a.id, s);
    const pending = host._approveTool(a.id, s, "Computer", { action: "key", text: "ctrl+s" }, "k1");
    await vi.waitFor(() => expect(posts(host, "approvalRequest")).toHaveLength(1));
    expect(posts(host, "approvalRequest")[0].request.detail).toBe("Press ctrl+s in notepad.exe - Untitled - Notepad");
    host._cancelSession(a.id);
    expect(await pending).toBe(false);
    setComputerHost(undefined);
    expect(await host._computerApprovalDetail(a.id, { action: "key", text: "enter" })).toBe("Press enter");
  });
  it("does not wait forever for a slow window lookup", async () => {
    const { host, a } = await fixture({ approval: "ask" });
    fake.foreground = () => new Promise(() => {});
    vi.useFakeTimers();
    const detail = host._computerApprovalDetail(a.id, { action: "type", text: "x" });
    await vi.advanceTimersByTimeAsync(1600);
    expect(await detail).toBe('Type "x"');
    vi.useRealTimers();
  });
  it("does not raise a card in auto and new-apps modes, or for screenshots", async () => {
    for (const approval of ["auto", "new-apps"] as const) {
      const { host, a } = await fixture({ approval });
      const s = session(); host._sessions.set(a.id, s);
      expect(await host._approveTool(a.id, s, "Computer", { action: "left_click", coordinate: [1, 1] }, "c")).toBe(true);
      expect(posts(host, "approvalRequest")).toHaveLength(0);
    }
    const { host, a } = await fixture({ approval: "ask" });
    const s = session(); host._sessions.set(a.id, s);
    expect(await host._approveTool(a.id, s, "Computer", { action: "screenshot" }, "c")).toBe(true);
    expect(posts(host, "approvalRequest")).toHaveLength(0);
  });
  it("'Only ask for new apps' on a computer card changes this session's approval (not the global setting) and approves", async () => {
    const { host, a, set } = await fixture({ approval: "ask" });
    await host._store.update(a.id, { composer: { startedAt: 1 } });
    const s = session(); host._sessions.set(a.id, s);
    const pending = host._approveTool(a.id, s, "Computer", { action: "key", text: "enter" }, "c");
    await vi.waitFor(() => expect(posts(host, "approvalRequest")).toHaveLength(1));
    await host._resolveApproval({ requestId: posts(host, "approvalRequest")[0].request.requestId, approve: true, setComputerApproval: "new-apps", addPattern: "allow", pattern: "ignored" });
    expect(await pending).toBe(true);
    expect(set).not.toHaveBeenCalled();
    expect(host._store.get(a.id).composer.computer.approval).toBe("new-apps");
    expect(host._approvalPolicy(a.id).computer.mode).toBe("allow");
    expect(host._approvalPolicy().computer.mode).toBe("ask");
  });
  it("rejects invalid approval modes from the renderer", async () => {
    const { host, a, set } = await fixture({ approval: "ask" });
    const s = session(); host._sessions.set(a.id, s);
    const pending = host._approveTool(a.id, s, "Computer", { action: "key", text: "enter" }, "c");
    await vi.waitFor(() => expect(posts(host, "approvalRequest")).toHaveLength(1));
    await host._resolveApproval({ requestId: posts(host, "approvalRequest")[0].request.requestId, approve: false, setComputerApproval: "yolo" });
    expect(await pending).toBe(false);
    expect(set).not.toHaveBeenCalled();
  });
});

describe("computer consent cards", () => {
  async function ask(host: any, a: { id: string }, request: ComputerConsentRequest, signal = new AbortController().signal) {
    const s = session(); host._sessions.set(a.id, s);
    const answer = host._requestComputerConsent(a.id, s, request, signal);
    await vi.waitFor(() => expect(posts(host, "approvalRequest").length).toBeGreaterThan(0));
    const sent = posts(host, "approvalRequest").at(-1).request;
    return { answer, sent, s };
  }
  it("raises a consent card that is marked as consent and carries no tool input", async () => {
    const { host, a } = await fixture();
    const { answer, sent, s } = await ask(host, a, appRequest);
    expect(sent).toMatchObject({ toolName: "Computer", actionType: "computer", detail: "Allow control of notepad.exe?", consent: { kind: "app", app: "notepad.exe", title: "Untitled - Notepad" }, input: {} });
    expect(s.pendingApprovals.size).toBe(1);
    await host._resolveApproval({ requestId: sent.requestId, approve: true });
    expect(await answer).toBe("once");
    expect(s.pendingApprovals.size).toBe(0);
    expect(posts(host, "approvalResolved")).toEqual([expect.objectContaining({ requestId: sent.requestId, approved: true })]);
  });
  it("deny resolves to deny", async () => {
    const { host, a } = await fixture();
    const { answer, sent } = await ask(host, a, sessionRequest);
    await host._resolveApproval({ requestId: sent.requestId, approve: false });
    expect(await answer).toBe("deny");
  });
  it("'Always allow' appends the trusted app name to allowedApps instead of the approval policy, ignoring the renderer's pattern", async () => {
    const { host, a, set, features } = await fixture({ allowedApps: ["calc"] });
    const { answer, sent } = await ask(host, a, appRequest);
    await host._resolveApproval({ requestId: sent.requestId, approve: true, addPattern: "allow", pattern: "evil.exe" });
    expect(await answer).toBe("always");
    expect(set).toHaveBeenCalledTimes(1);
    expect(set.mock.calls[0][0]).toEqual({ computerUse: expect.objectContaining({ allowedApps: ["calc", "notepad.exe"] }) });
    expect(features.computerUse.allowedApps).toEqual(["calc", "notepad.exe"]);
    expect(JSON.stringify(set.mock.calls)).not.toContain("evil.exe");
  });
  it("'Always' is not honoured for the session consent", async () => {
    const { host, a, set } = await fixture();
    const { answer, sent } = await ask(host, a, sessionRequest);
    await host._resolveApproval({ requestId: sent.requestId, approve: true, addPattern: "allow", pattern: "x" });
    expect(await answer).toBe("once");
    expect(set).not.toHaveBeenCalled();
  });
  it("a policy-only message (no decision) leaves the card open", async () => {
    const { host, a } = await fixture();
    const { answer, sent, s } = await ask(host, a, appRequest);
    await host._resolveApproval({ requestId: sent.requestId });
    expect(s.pendingApprovals.size).toBe(1);
    host._reevaluatePendingApprovals();
    expect(s.pendingApprovals.size).toBe(1);
    await host._resolveApproval({ requestId: sent.requestId, approve: false });
    expect(await answer).toBe("deny");
  });
  it("denies when the run is cancelled or the tool signal aborts", async () => {
    const { host, a } = await fixture();
    const { answer, s } = await ask(host, a, sessionRequest);
    s.abort.abort();
    expect(await answer).toBe("deny");
    const second = await fixture();
    const ac = new AbortController();
    const asked = await ask(second.host, second.a, appRequest, ac.signal);
    ac.abort();
    expect(await asked.answer).toBe("deny");
    expect(asked.s.pendingApprovals.size).toBe(0);
  });
  it("is denied immediately for an already aborted run", async () => {
    const { host, a } = await fixture();
    const s = session(); s.abort.abort(); host._sessions.set(a.id, s);
    expect(await host._requestComputerConsent(a.id, s, appRequest, new AbortController().signal)).toBe("deny");
  });
});

describe("computer run options", () => {
  it("are only built for the desktop app with a host and the feature on", async () => {
    const { host, a, features } = await fixture();
    const s = session();
    expect(host._computerOptions(a.id, s, "claude-sonnet-5-5")).toBeUndefined();
    Object.assign(vscode.env, { desktop: true });
    expect(host._computerOptions(a.id, s, "claude-sonnet-5-5")).toBeDefined();
    features.computerUse = { ...features.computerUse, enabled: false };
    expect(host._computerOptions(a.id, s, "claude-sonnet-5-5")).toBeUndefined();
    features.computerUse = { ...features.computerUse, enabled: true };
    setComputerHost(undefined);
    expect(host._computerOptions(a.id, s, "claude-sonnet-5-5")).toBeUndefined();
  });
  it("reads settings live, detects vision and cancels the conversation on stop", async () => {
    const { host, a, features } = await fixture();
    Object.assign(vscode.env, { desktop: true });
    const s = session(); host._sessions.set(a.id, s);
    const options = host._computerOptions(a.id, s, "api::claude-sonnet-5-5");
    expect(options).toMatchObject({ runKey: a.id, vision: true });
    features.computerUse = { ...features.computerUse, maxEdge: 777 };
    expect(options.getSettings().maxEdge).toBe(777);
    expect(host._computerOptions(a.id, s, "some-unlisted-model").vision).toBeUndefined();
    options.stopRun("shortcut");
    expect(s.abort.signal.aborted).toBe(true);
  });
  it("are handed to the agent loop, and Computer is listed as unavailable otherwise", async () => {
    const { host, a, features } = await fixture();
    host._resolveProviderForModel = vi.fn(async () => ({ baseUrl: "https://api.example.test", apiKey: "k", model: "m", anthropic: false }));
    vi.mocked(runAgent).mockResolvedValue(undefined);
    await host._handleMessage("hello", undefined, { convId: a.id });
    let options = vi.mocked(runAgent).mock.calls[0][0];
    expect(options.computer).toBeUndefined();
    expect(options.unavailableTools).toContain("Computer");
    Object.assign(vscode.env, { desktop: true });
    await host._handleMessage("again", undefined, { convId: a.id });
    options = vi.mocked(runAgent).mock.calls[1][0];
    expect(options.computer).toMatchObject({ runKey: a.id });
    expect(options.unavailableTools).not.toContain("Computer");
    expect(options.unavailableTools).toContain("ReadLints");
    features.computerUse = { ...features.computerUse, enabled: false };
    await host._handleMessage("third", undefined, { convId: a.id });
    expect(vi.mocked(runAgent).mock.calls[2][0].unavailableTools).toContain("Computer");
  });
});

describe("transcript screenshot retention", () => {
  it("never saves screenshots with the conversation (they stay in memory for the live transcript)", async () => {
    const { host, a } = await fixture();
    const blocks: ToolBlock[] = Array.from({ length: 30 }, (_, i) => ({ kind: "tool", callId: `c${i}`, name: "Computer", input: {}, status: "completed", result: "ok", shots: [{ dataUrl: "data:image/jpeg;base64,AA==", width: 1, height: 1, label: `s${i}` }] }));
    const s = { ...session(), turns: [{ role: "assistant", blocks }] as unknown as Turn[], history: [] };
    const update = vi.spyOn(host._store, "update");
    host._persistTurnsNow(a.id, s);
    await vi.waitFor(() => expect(update).toHaveBeenCalled());
    const saved = (update.mock.calls[0][1] as { turns: unknown }).turns as Array<{ blocks: ToolBlock[] }>;
    expect(saved[0].blocks.filter(b => b.shots).length).toBe(0);
    expect(JSON.stringify(saved)).not.toContain("data:image");
    expect(saved[0].blocks[29].result).toContain("[screenshot not retained]");
    expect(s.turns[0] && (s.turns[0] as unknown as { blocks: ToolBlock[] }).blocks.filter(b => b.shots)).toHaveLength(30);
  });
});
