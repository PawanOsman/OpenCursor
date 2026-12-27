/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as React from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MODEL_CATALOG, PROVIDER_PRESETS, kindMatches } from "@opencursor/core/stores/featureStore";
import { EMPTY_FEATURES, PROVIDER_PRESETS as UI_PROVIDER_PRESETS, POPULAR_KINDS, type FeatureConfig, type ModelDef, type OAuthStatus, type ProviderConfig } from "../features";
import { ModelsPanel } from "./ModelsPanel";
import { vscode } from "../../shared/vscode";
import type { ModelsStatus } from "../features";

vi.mock("@opencursor/host", () => ({ EventEmitter: class { event = () => ({ dispose() {} }); fire() {} } }));
vi.mock("../../shared/vscode", () => ({ vscode: { postMessage: vi.fn() } }));

let root: Root;
let container: HTMLDivElement;
let createRoot: typeof import("react-dom/client").createRoot;
let closeDOM: () => void;
const saved = vi.fn<(patch: Partial<FeatureConfig>) => void>();
const fetchModels = vi.fn();

const connected = ["openai", "anthropic", "xai", "deepseek", "moonshot", "z-ai", "minimax", "qwen"].map(kind => ({
  id: `popular:${kind}`, kind, name: kind, baseUrl: UI_PROVIDER_PRESETS[kind as keyof typeof UI_PROVIDER_PRESETS].baseUrl, hasKey: true,
})) as ProviderConfig[];
const signedIn: OAuthStatus = { accounts: [{ id: "codex-one", kind: "codex" }, { id: "claude-one", kind: "claude-code" }], errors: {} };
function Harness({ providers = connected, oauthStatus = signedIn, modelList = [], customModels = [], status }: {
  providers?: ProviderConfig[]; oauthStatus?: OAuthStatus; modelList?: ModelDef[]; customModels?: ModelDef[]; status?: ModelsStatus;
}) {
  const [features, setFeatures] = React.useState<FeatureConfig>(() => ({
    ...structuredClone(EMPTY_FEATURES),
    // A saved list from before these models shipped is not an exclusive allowlist.
    enabledModels: ["gpt-5.4"],
    disabledModels: ["gpt-6-luna", "claude-opus-5-5"],
    providers,
    customModels,
  }));
  return <ModelsPanel models={[]} modelList={modelList} catalog={MODEL_CATALOG} features={features}
    setFeatures={patch => { saved(patch); setFeatures(previous => ({ ...previous, ...patch })); }}
    fetchModels={fetchModels} status={status} llamacppStatus={{ installed: false, running: {}, loading: {}, errors: {}, logs: {} }}
    ollamaModels={[]} oauthStatus={oauthStatus} />;
}

function search(value: string) {
  const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function cards(): HTMLElement[] { return [...container.querySelectorAll<HTMLElement>(".feature-card")]; }
function title(card: HTMLElement) { return card.querySelector(".fc-title-input > span")?.textContent; }
function cardFor(provider: string): HTMLElement {
  const card = cards().find(element => title(element) === provider);
  if (!card) throw new Error(`Provider section not found: ${provider}`);
  return card;
}
function rowFor(provider: string, model: string): HTMLElement {
  const row = [...cardFor(provider).querySelectorAll<HTMLElement>(".model-row")].find(element =>
    [...element.querySelectorAll(".model-name > span")].some(span => span.textContent === model));
  if (!row) throw new Error(`Model ${model} not found under ${provider}`);
  return row;
}
function toggle(provider: string, model: string): HTMLInputElement {
  return rowFor(provider, model).querySelector<HTMLInputElement>('input[type="checkbox"]')!;
}

// Keep the node loader for the real host catalog's mocked vscode dependency.
// Install a DOM before loading React DOM so input events use its browser path.
beforeAll(async () => {
  const moduleName = "jsdom";
  const { JSDOM } = await import(moduleName);
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost" });
  for (const key of ["window", "document", "navigator", "HTMLElement", "HTMLInputElement", "Event", "MouseEvent", "Node", "getComputedStyle"]) {
    vi.stubGlobal(key, key === "window" ? dom.window : dom.window[key]);
  }
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  ({ createRoot } = await import("react-dom/client"));
  closeDOM = () => dom.window.close();
});
afterAll(() => { closeDOM(); vi.unstubAllGlobals(); });
beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Harness />));
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

describe("current catalog in the actual Models panel", () => {
  it("keeps connection presets identical in host and settings", () => {
    expect(UI_PROVIDER_PRESETS).toEqual(PROVIDER_PRESETS);
    for (const kind of ["xai", "deepseek", "moonshot", "z-ai", "minimax", "qwen"]) {
      expect(POPULAR_KINDS).toContain(kind);
      expect(MODEL_CATALOG.some(model => kindMatches(model.kind, kind))).toBe(true);
    }
  });

  it("hides unconnected providers and unavailable local runtimes", () => {
    act(() => root.render(<Harness key="empty" providers={[]} oauthStatus={{ accounts: [], errors: {} }} />));
    expect(cards()).toHaveLength(0);
    expect(container.textContent).toContain("Connect and enable a provider");
    expect(saved).not.toHaveBeenCalled();
  });

  it("hides disabled providers, disabled accounts and key pools without a usable key", () => {
    const providers = connected.map(provider => ({ ...provider, enabled: false }));
    providers[0] = { ...providers[0], enabled: true, apiKeys: [{ id: "off", label: "Disabled", hasKey: true, enabled: false }] };
    providers[1] = { ...providers[1], enabled: true, apiKeys: [{ id: "missing", label: "Missing", hasKey: false }] };
    providers[3] = { ...providers[3], enabled: true, hasKey: false, apiKeys: [{ id: "ready", label: "Work", hasKey: true }] };
    act(() => root.render(<Harness key="disabled" providers={providers} oauthStatus={{ accounts: signedIn.accounts.map(account => ({ ...account, disabled: true })), errors: {} }} />));
    expect(cards().map(title)).toEqual(["DeepSeek"]);
    expect(cardFor("DeepSeek").textContent).toContain("connected");
  });

  it.each([
    ["GPT-6 Sol", "gpt-6-sol", "GPT-6 Sol", ["OpenAI", "OpenAI Codex"]],
    ["gpt-6-luna", "gpt-6-luna", "GPT-6 Luna", ["OpenAI", "OpenAI Codex"]],
    ["Opus 5.5", "claude-opus-5-5", "Claude Opus 5.5", ["Anthropic", "Claude Code"]],
    ["grok-4.7", "grok-4.7", "Grok 4.7", ["xAI"]],
    ["DeepSeek V4.1", "deepseek-flash", "DeepSeek V4.1 Flash", ["DeepSeek"]],
    ["kimi-k3", "kimi-k3", "Kimi K3", ["Moonshot / Kimi"]],
    ["glm-5.3-flashx", "glm-5.3-flashx", "GLM-5.3 FlashX", ["Z.ai"]],
    ["MiniMax M3", "MiniMax-M3", "MiniMax M3", ["MiniMax"]],
    ["qwen3.8-max", "qwen3.8-max", "Qwen3.8 Max", ["Qwen"]],
  ])("finds %s by name or ID only under its serving providers", (query, id, name, providers) => {
    search(query as string);
    expect(cards().map(title).sort()).toEqual([...(providers as string[])].sort());
    for (const provider of providers as string[]) {
      const row = rowFor(provider, id as string);
      expect(row.textContent).toContain(name);
      expect(row.querySelector('input[type="checkbox"]')).not.toBeNull();
    }
    expect(saved).not.toHaveBeenCalled();
  });

  it("enables newly shipped defaults despite an older saved list and retains explicit disables", () => {
    search("gpt-6-");
    for (const provider of ["OpenAI", "OpenAI Codex"]) {
      expect(toggle(provider, "gpt-6-sol").checked).toBe(true);
      expect(toggle(provider, "gpt-6-luna").checked).toBe(false);
    }
    act(() => toggle("OpenAI", "gpt-6-sol").click());
    // Only the OpenAI row is disabled: the entry is scoped to its provider.
    expect(saved).toHaveBeenLastCalledWith({ enabledModels: ["gpt-5.4"], disabledModels: ["gpt-6-luna", "claude-opus-5-5", "popular:openai::gpt-6-sol"] });
    expect(toggle("OpenAI", "gpt-6-sol").checked).toBe(false);
    expect(toggle("OpenAI Codex", "gpt-6-sol").checked).toBe(true);
    search("grok-4.7");
    expect(toggle("xAI", "grok-4.7").checked).toBe(true);
    search("claude-opus-5-5");
    expect(toggle("Anthropic", "claude-opus-5-5").checked).toBe(false);
  });

  it("restores one provider's copy of a legacy-disabled model without changing the other provider's copy", () => {
    search("gpt-6-luna");
    act(() => toggle("OpenAI Codex", "gpt-6-luna").click());
    // The shared bare entry is converted: OpenAI keeps its disabled state explicitly, Codex is enabled.
    expect(saved).toHaveBeenLastCalledWith({ enabledModels: ["gpt-5.4", "__oauth__:codex::gpt-6-luna"], disabledModels: ["claude-opus-5-5", "popular:openai::gpt-6-luna"] });
    expect(toggle("OpenAI Codex", "gpt-6-luna").checked).toBe(true);
    expect(toggle("OpenAI", "gpt-6-luna").checked).toBe(false);
    search("no-model-matches-this-query");
    expect(container.textContent).toContain('No models match "no-model-matches-this-query".');
    expect(cards()).toHaveLength(0);
    expect(saved).toHaveBeenCalledOnce();
  });

  it("shows only discovered Antigravity variants while retaining the refresh action before discovery", () => {
    const oauthStatus: OAuthStatus = { accounts: [{ id: "google", kind: "antigravity" }], errors: {} };
    act(() => root.render(<Harness key="antigravity" providers={[]} oauthStatus={oauthStatus} />));
    const card = cards()[0];
    expect(card.textContent).toContain("0/0 enabled");
    const refresh = card.querySelector<HTMLButtonElement>('button[title="Refresh models from this provider"]')!;
    expect(refresh.disabled).toBe(false);
    act(() => refresh.click());
    expect(fetchModels).toHaveBeenCalled();
    const modelList: ModelDef[] = ["high", "medium"].map((variant) => ({
      id: `gemini-3.8-flash-${variant}`, name: `Gemini 3.8 Flash (${variant})`, kind: "antigravity", providerId: "oauth:antigravity",
    }));
    act(() => root.render(<Harness key="antigravity" providers={[]} oauthStatus={oauthStatus} modelList={modelList} />));
    search("gemini-3.8-flash");
    expect(cards()).toHaveLength(1);
    expect(container.textContent).toContain("gemini-3.8-flash-high");
    expect(container.textContent).toContain("gemini-3.8-flash-medium");
    expect(container.textContent).not.toContain("gemini-3.8-flash-low");
    expect(container.querySelectorAll(".model-row")).toHaveLength(2);
  });

  it.each(["deepseek-v4.1-flash-1214", "glm-5.4"])("scopes manual %s rows to each compatible provider", (id) => {
    const providers: ProviderConfig[] = ["a", "b"].map(name => ({
      id: name, name, kind: "openai", baseUrl: `https://${name}.example.com/v1`, hasKey: true,
    }));
    act(() => root.render(<Harness key="manual" providers={providers} />));
    for (const name of ["a", "b"]) {
      const card = cardFor(name);
      act(() => card.querySelector<HTMLElement>(".fc-head")!.click());
      const input = card.querySelector<HTMLInputElement>(".add-model-row input")!;
      const add = card.querySelector<HTMLButtonElement>(".add-model-row button")!;
      for (const value of [id, ` ${id} `]) {
        act(() => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        act(() => add.click());
      }
      expect(toggle(name, id).checked).toBe(true);
    }
    expect(saved).toHaveBeenCalledTimes(2);
    act(() => rowFor("a", id).querySelector<HTMLButtonElement>('[title="Remove model"]')!.click());
    expect(cardFor("a").querySelector(".model-row")).toBeNull();
    expect(toggle("b", id).checked).toBe(true);
    expect(rowFor("b", id).querySelector(".badge-tag")?.textContent).toBe("custom");
  });

  it("does not mark a discovered model as manual on a different provider", () => {
    const id = "shared-model";
    const model = { id, name: id, kind: "openai" as const };
    const customModels = [{ ...model, providerId: "popular:openai" }];
    const modelList = [{ ...model, providerId: "popular:deepseek", kind: "deepseek" as const }];
    act(() => root.render(<Harness key="discovered" customModels={customModels} modelList={modelList} />));
    search(id);
    expect(rowFor("OpenAI", id).querySelector('[title="Remove model"]')).not.toBeNull();
    expect(rowFor("DeepSeek", id).querySelector('[title="Remove model"]')).toBeNull();
    expect(rowFor("DeepSeek", id).querySelector(".badge-tag")).toBeNull();
  });

  it("keeps Antigravity custom entries advertised and scoped to the account provider", () => {
    const oauthStatus: OAuthStatus = { accounts: [{ id: "google", kind: "antigravity" }], errors: {} };
    const customModels: ModelDef[] = [
      { id: "project-model", name: "Available custom", kind: "antigravity", providerId: "oauth:antigravity" },
      { id: "missing-model", name: "Unavailable custom", kind: "antigravity", providerId: "oauth:antigravity" },
      { id: "foreign-model", name: "API custom", kind: "antigravity", providerId: "custom-api" },
    ];
    const modelList: ModelDef[] = [
      { id: "project-model", name: "project-model", kind: "antigravity", providerId: "oauth:antigravity" },
      { id: "foreign-model", name: "API custom", kind: "antigravity", providerId: "custom-api" },
    ];
    act(() => root.render(<Harness key="antigravity-custom" providers={[]} oauthStatus={oauthStatus} modelList={modelList} customModels={customModels} />));
    search("model");
    expect(cards()).toHaveLength(1);
    expect(container.querySelectorAll(".model-row")).toHaveLength(1);
    expect(container.textContent).toContain("project-model");
    expect(container.textContent).not.toContain("missing-model");
    expect(container.textContent).not.toContain("foreign-model");
  });

  it("treats an empty Antigravity refresh as authoritative and replaces stale refresh IDs on a global update", () => {
    const oauthStatus: OAuthStatus = { accounts: [{ id: "google", kind: "antigravity" }], errors: {} };
    const modelList: ModelDef[] = [{ id: "gemini-3.8-flash-high", name: "Flash high", kind: "antigravity", providerId: "oauth:antigravity" }];
    act(() => root.render(<Harness key="antigravity-refresh" providers={[]} oauthStatus={oauthStatus} modelList={modelList} />));
    search("gemini-3.8-flash");
    expect(container.querySelectorAll(".model-row")).toHaveLength(1);
    act(() => window.dispatchEvent(new window.MessageEvent("message", { data: { type: "providerModelsFetched", providerId: "oauth:antigravity", models: [] } })));
    expect(cards()).toHaveLength(0);
    act(() => window.dispatchEvent(new window.MessageEvent("message", { data: { type: "providerModelsFetched", providerId: "oauth:antigravity", models: ["gemini-3.8-flash-medium"] } })));
    expect(container.textContent).toContain("gemini-3.8-flash-medium");
    expect(container.textContent).not.toContain("gemini-3.8-flash-high");
    act(() => window.dispatchEvent(new window.MessageEvent("message", { data: { type: "modelsFetched", modelList } })));
    expect(container.textContent).toContain("gemini-3.8-flash-high");
    expect(container.textContent).not.toContain("gemini-3.8-flash-medium");
  });
});

describe("model refresh and source status", () => {
  const posted = () => vi.mocked(vscode.postMessage).mock.calls.map(([message]) => message as Record<string, unknown>);
  const refreshButton = (provider: string) => cardFor(provider).querySelector<HTMLButtonElement>('button[title="Refresh models from this provider"]')!;
  const deliver = (data: unknown) => act(() => window.dispatchEvent(new window.MessageEvent("message", { data })));

  it("asks for the cached list on mount and forces a refresh only from Refresh all", () => {
    expect(fetchModels).toHaveBeenCalledWith();
    const refreshAll = [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Refresh all"))!;
    act(() => refreshAll.click());
    expect(fetchModels).toHaveBeenLastCalledWith(true);
  });

  it("spins Refresh all while the host reports a refresh in progress", () => {
    act(() => root.render(<Harness status={{ refreshing: true, sources: [] }} />));
    const refreshAll = [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Refresh all"))!;
    expect(refreshAll.disabled).toBe(true);
    expect(refreshAll.querySelector(".llama-spinner")).not.toBeNull();
  });

  it("sends a unique request id per provider refresh and ignores replies to older requests", () => {
    act(() => refreshButton("OpenAI").click());
    const first = posted().find(message => message.type === "fetchModels")!;
    expect(first).toMatchObject({ providerId: "popular:openai", providerKind: "openai" });
    expect(typeof first.requestId).toBe("string");
    expect(refreshButton("OpenAI").disabled).toBe(true);
    deliver({ type: "providerModelsFetched", providerId: "popular:openai", requestId: "older", error: "stale failure" });
    expect(refreshButton("OpenAI").disabled).toBe(true);
    expect(cardFor("OpenAI").querySelector("[data-model-source-problem]")).toBeNull();
    deliver({ type: "providerModelsFetched", providerId: "popular:openai", requestId: first.requestId, error: "Invalid key" });
    expect(refreshButton("OpenAI").disabled).toBe(false);
    // The error shows on the collapsed header, not only inside the expanded body.
    const badge = cardFor("OpenAI").querySelector<HTMLElement>("[data-model-source-problem]")!;
    expect(badge.textContent).toBe("refresh failed");
    expect(badge.title).toBe("Invalid key");
    act(() => refreshButton("OpenAI").click());
    const second = posted().filter(message => message.type === "fetchModels")[1];
    expect(second.requestId).not.toBe(first.requestId);
  });

  it("stops the spinner after 35 seconds and reports a timeout", () => {
    vi.useFakeTimers();
    try {
      act(() => refreshButton("OpenAI").click());
      act(() => { vi.advanceTimersByTime(30_000); });
      expect(refreshButton("OpenAI").disabled).toBe(true);
      act(() => { vi.advanceTimersByTime(5_001); });
      expect(refreshButton("OpenAI").disabled).toBe(false);
      expect(cardFor("OpenAI").querySelector<HTMLElement>("[data-model-source-problem]")!.title).toBe("Timed out");
    } finally { vi.useRealTimers(); }
  });

  it("marks stale and failed sources on the collapsed provider header", () => {
    const status: ModelsStatus = { refreshing: false, sources: [
      { scope: "popular:openai", providerId: "popular:openai", providerName: "OpenAI", status: "stale", error: "HTTP 503" },
      { scope: "__oauth__:codex", providerId: "oauth:codex", providerName: "OpenAI Codex", status: "error", error: "Signed out" },
      { scope: "popular:anthropic", providerId: "popular:anthropic", providerName: "Anthropic", status: "ok" },
    ] };
    act(() => root.render(<Harness status={status} />));
    expect(cardFor("OpenAI").querySelector<HTMLElement>("[data-model-source-problem]")).toMatchObject({ textContent: "stale", title: "HTTP 503" });
    expect(cardFor("OpenAI Codex").querySelector<HTMLElement>("[data-model-source-problem]")).toMatchObject({ textContent: "error", title: "Signed out" });
    expect(cardFor("Anthropic").querySelector("[data-model-source-problem]")).toBeNull();
  });

  it("uses the host scopedId as the toggle key", () => {
    const modelList: ModelDef[] = [{ id: "gpt-6-sol", name: "GPT-6 Sol", kind: "openai", providerId: "popular:openai", scopedId: "popular:openai::gpt-6-sol" }];
    act(() => root.render(<Harness modelList={modelList} />));
    search("gpt-6-sol");
    act(() => toggle("OpenAI", "gpt-6-sol").click());
    expect(saved.mock.lastCall![0].disabledModels).toContain("popular:openai::gpt-6-sol");
    expect(toggle("OpenAI Codex", "gpt-6-sol").checked).toBe(true);
  });
});
