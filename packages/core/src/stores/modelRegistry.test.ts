/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listModels } from "../agent/provider";
import { getStatus, isConnected, listOAuthModels, onOAuthStatus } from "../agent/oauth";
import { listModels as listOllamaModels } from "../agent/ollama";
import {
  CHANGE_DEBOUNCE_MS, getAllModels, initModelRegistry, isTransientListingError, onAllModels, refreshAllModels,
  resetModelRegistryForTests, scopeModelId, updateSourceModels,
} from "./modelRegistry";

vi.mock("../agent/provider", () => ({ listModels: vi.fn() }));
vi.mock("../logging", () => ({ logError: vi.fn() }));
vi.mock("../agent/oauth", () => ({
  onOAuthStatus: vi.fn(), isConnected: vi.fn(), listOAuthModels: vi.fn(), getStatus: vi.fn(() => ({ accounts: [] })),
  OAUTH_LABEL: { codex: "Codex", "claude-code": "Claude Code", antigravity: "Antigravity" },
}));
vi.mock("../agent/ollama", () => ({ listModels: vi.fn() }));
vi.mock("./featureStore", () => ({ providerEnabled: (provider: { enabled?: boolean }) => provider.enabled !== false }));
vi.mock("../agent/semanticIndex", () => ({ setEmbedModel: vi.fn(), setRemoteEmbedModel: vi.fn(), EMBED_MODELS: [{ id: "minilm" }] }));

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
const secrets = { getProviderKey: async () => "fixture-key" } as any;

function store(initial: any) {
  let features = { embedModel: "minilm", ...initial };
  const featureStore = {
    get: () => features,
    set: (next: any) => { features = { ...features, ...next }; },
    onDidChange: vi.fn(), sourceEpoch: 0,
    nameFor: (id: string, kind: string) => `${kind}/${id}`,
    optionsFor: (_id: string, kind?: string) => [{ key: "reasoning_effort", label: "Effort", type: "select", value: kind }],
  };
  return featureStore;
}
const changed = (featureStore: ReturnType<typeof store>) => featureStore.onDidChange.mock.calls[0][0]();
const api = (id = "api", baseUrl = "https://api.example.test") => ({ id, name: id.toUpperCase(), kind: "openai", baseUrl });

beforeEach(() => {
  vi.clearAllMocks();
  resetModelRegistryForTests();
  vi.mocked(isConnected).mockReturnValue(false);
  vi.mocked(getStatus).mockReturnValue({ accounts: [] } as any);
  vi.mocked(listOllamaModels).mockRejectedValue(new Error("ECONNREFUSED"));
  vi.mocked(listOAuthModels).mockResolvedValue([]);
});
afterEach(() => vi.useRealTimers());

describe("model registry", () => {
  it("keeps colliding ids per source and gives each its composer id", async () => {
    vi.mocked(isConnected).mockImplementation((kind) => kind === "codex");
    vi.mocked(listModels).mockResolvedValue([{ id: "shared-model" }, { id: "shared-model" }] as any);
    vi.mocked(listOAuthModels).mockResolvedValue(["shared-model", "shared-model"]);
    const featureStore = store({ providers: [
      { id: "popular:openai", name: "OpenAI", kind: "openai", baseUrl: "https://api.example.test" },
      { id: "custom", name: "Custom", kind: "openai", baseUrl: "https://custom.example.test" },
      { id: "disabled", name: "Disabled", kind: "openai", baseUrl: "https://disabled.example.test", enabled: false },
    ] });
    initModelRegistry(featureStore as any, secrets);
    const result = await refreshAllModels();
    expect(result.modelList.map((model) => [model.providerId, model.id, model.scopedId])).toEqual([
      ["popular:openai", "shared-model", "popular:openai::shared-model"],
      ["custom", "shared-model", "custom::shared-model"],
      ["oauth:codex", "shared-model", "__oauth__:codex::shared-model"],
    ]);
    expect(result.models).toEqual(["shared-model"]);
    expect(result.modelList.at(-1)).toMatchObject({ name: "codex/shared-model", options: [{ value: "codex" }] });
    expect(listModels).toHaveBeenCalledTimes(2);
    // Strict listing: a failed live list must throw so the last known one can be kept.
    expect(listOAuthModels).toHaveBeenCalledWith("codex", { strict: true });
    expect(result.status).toMatchObject({ refreshing: false });
    expect(getAllModels()).toBe(result);
    expect(scopeModelId("shared-model")).toBe("popular:openai::shared-model");
    expect(scopeModelId("custom::shared-model")).toBe("custom::shared-model");
    expect(scopeModelId("unknown")).toBe("unknown");
  });

  it("keeps the last known list on a transient failure and drops it on a permanent one", async () => {
    vi.mocked(listModels).mockResolvedValueOnce([{ id: "m1" }] as any);
    const featureStore = store({ providers: [api()] });
    initModelRegistry(featureStore as any, secrets);
    await refreshAllModels();

    vi.mocked(listModels).mockRejectedValueOnce(httpError(503));
    let result = await refreshAllModels({ force: true });
    expect(result.modelList.map((m) => m.id)).toEqual(["m1"]);
    expect(result.status.sources).toEqual([expect.objectContaining({ scope: "api", status: "stale", error: "HTTP 503" })]);

    vi.mocked(listModels).mockRejectedValueOnce(httpError(401));
    result = await refreshAllModels({ force: true });
    expect(result.modelList).toEqual([]);
    expect(result.status.sources).toEqual([expect.objectContaining({ scope: "api", status: "error", error: "HTTP 401" })]);
  });

  it("does not carry a provider's models over to a changed endpoint", async () => {
    vi.useFakeTimers();
    vi.mocked(listModels).mockResolvedValueOnce([{ id: "old-model" }] as any);
    const featureStore = store({ providers: [api("api", "https://old.example.test")] });
    initModelRegistry(featureStore as any, secrets);
    await refreshAllModels();
    vi.mocked(listModels).mockRejectedValueOnce(Object.assign(new Error("timed out"), { name: "TimeoutError" }));
    featureStore.set({ providers: [api("api", "https://new.example.test")] });
    changed(featureStore);
    await vi.advanceTimersByTimeAsync(CHANGE_DEBOUNCE_MS);
    const result = await refreshAllModels();
    expect(result.modelList).toEqual([]);
    expect(result.status.sources[0]).toMatchObject({ status: "error" });
  });

  it("paints the stored lists before the network and saves new ones", async () => {
    const saved = { sources: [{ scope: "api", ids: ["cached"], status: "ok", fetchedAt: 1, baseUrl: "https://api.example.test" }] };
    const storage = { get: vi.fn(() => saved) as any, update: vi.fn(async () => undefined) };
    let finish!: (models: { id: string }[]) => void;
    vi.mocked(listModels).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve as any; }));
    initModelRegistry(store({ providers: [api()] }) as any, secrets, storage);
    expect(getAllModels()?.modelList.map((m) => m.scopedId)).toEqual(["api::cached"]);
    expect(getAllModels()?.status.refreshing).toBe(true);
    finish([{ id: "fresh" }]);
    const result = await refreshAllModels();
    expect(result.modelList.map((m) => m.scopedId)).toEqual(["api::fresh"]);
    expect(storage.update).toHaveBeenLastCalledWith("ocursor.modelRegistry.v1", { sources: [expect.objectContaining({ scope: "api", ids: ["fresh"], status: "ok" })] });
  });

  it("serves fresh data without the network unless forced", async () => {
    vi.mocked(listModels).mockResolvedValue([{ id: "m" }] as any);
    initModelRegistry(store({ providers: [api()] }) as any, secrets);
    await refreshAllModels();
    await refreshAllModels();
    expect(listModels).toHaveBeenCalledTimes(1);
    await refreshAllModels({ force: true });
    expect(listModels).toHaveBeenCalledTimes(2);
  });

  it("refetches once for a burst of source changes and never for unrelated settings", async () => {
    vi.useFakeTimers();
    vi.mocked(listModels).mockResolvedValue([{ id: "model" }] as any);
    const featureStore = store({ providers: [api()], chatTextSize: "default" });
    initModelRegistry(featureStore as any, secrets);
    await refreshAllModels();
    vi.mocked(listModels).mockClear();

    featureStore.set({ chatTextSize: "large", mcpServers: [{ name: "tool" }] });
    changed(featureStore);
    await vi.advanceTimersByTimeAsync(CHANGE_DEBOUNCE_MS);
    expect(listModels).not.toHaveBeenCalled();

    // A key action: the provider record changes and the key epoch moves, back to back.
    featureStore.set({ providers: [{ ...api(), apiKeys: [{ id: "k1" }] }] });
    changed(featureStore);
    featureStore.sourceEpoch++;
    changed(featureStore);
    await vi.advanceTimersByTimeAsync(CHANGE_DEBOUNCE_MS);
    await refreshAllModels();
    expect(listModels).toHaveBeenCalledTimes(1);

    // Names/options re-apply locally.
    const published = vi.fn();
    const dispose = onAllModels(published);
    featureStore.set({ modelOptions: { model: { reasoning_effort: "high" } } });
    changed(featureStore);
    await vi.advanceTimersByTimeAsync(CHANGE_DEBOUNCE_MS);
    dispose();
    expect(listModels).toHaveBeenCalledTimes(1);
    expect(published).toHaveBeenCalledTimes(1);
  });

  it("refetches when the account set changes, not on a repeated status emit", async () => {
    vi.useFakeTimers();
    vi.mocked(listModels).mockResolvedValue([]);
    initModelRegistry(store({ providers: [] }) as any, secrets);
    await refreshAllModels();
    const emit = vi.mocked(onOAuthStatus).mock.calls[0][0] as () => void;
    vi.mocked(listOAuthModels).mockClear();

    emit(); emit(); // token refresh errors, login progress
    await vi.advanceTimersByTimeAsync(CHANGE_DEBOUNCE_MS);
    expect(listOAuthModels).not.toHaveBeenCalled();

    vi.mocked(getStatus).mockReturnValue({ accounts: [{ id: "a1", kind: "codex" }] } as any);
    vi.mocked(isConnected).mockImplementation((kind) => kind === "codex");
    vi.mocked(listOAuthModels).mockResolvedValue(["gpt-x"]);
    emit(); emit();
    await vi.advanceTimersByTimeAsync(CHANGE_DEBOUNCE_MS);
    const result = await refreshAllModels();
    expect(listOAuthModels).toHaveBeenCalledTimes(1);
    expect(result.modelList.map((m) => m.scopedId)).toEqual(["__oauth__:codex::gpt-x"]);
  });

  it("falls back to an account's built-in list the first time its live list fails", async () => {
    vi.mocked(isConnected).mockImplementation((kind) => kind === "claude-code");
    vi.mocked(listOAuthModels).mockImplementation(async (_kind, opts) => {
      if (opts?.strict) throw httpError(500);
      return ["claude-built-in"];
    });
    initModelRegistry(store({ providers: [] }) as any, secrets);
    const result = await refreshAllModels();
    expect(result.modelList.map((m) => m.scopedId)).toEqual(["__oauth__:claude-code::claude-built-in"]);
    expect(result.status.sources[0]).toMatchObject({ providerId: "oauth:claude-code", status: "stale" });
  });

  it("keeps Ollama's last list while it is stopped and lists nothing if it never ran", async () => {
    vi.mocked(listModels).mockResolvedValue([]);
    initModelRegistry(store({ providers: [] }) as any, secrets);
    expect((await refreshAllModels()).sources).toEqual([]);
    vi.mocked(listOllamaModels).mockResolvedValueOnce([{ name: "llama3" }] as any);
    expect((await refreshAllModels({ force: true })).modelList.map((m) => m.scopedId)).toEqual(["ollama::llama3"]);
    expect((await refreshAllModels({ force: true })).status.sources[0]).toMatchObject({ scope: "__ollama__", status: "stale" });
  });

  it("takes one provider's listing from the settings page without a full refresh", async () => {
    vi.mocked(listModels).mockResolvedValue([{ id: "a" }] as any);
    initModelRegistry(store({ providers: [api()] }) as any, secrets);
    await refreshAllModels();
    updateSourceModels("api", ["a", "b", "b"], "https://api.example.test");
    expect(getAllModels()?.modelList.map((m) => m.id)).toEqual(["a", "b"]);
    expect(listModels).toHaveBeenCalledTimes(1);
  });

  it("classifies listing errors", () => {
    expect(isTransientListingError(httpError(429))).toBe(true);
    expect(isTransientListingError(httpError(502))).toBe(true);
    expect(isTransientListingError(httpError(401))).toBe(false);
    expect(isTransientListingError(httpError(404))).toBe(false);
    expect(isTransientListingError(Object.assign(new Error("t"), { name: "TimeoutError" }))).toBe(true);
    expect(isTransientListingError(new TypeError("fetch failed"))).toBe(true);
  });
});
