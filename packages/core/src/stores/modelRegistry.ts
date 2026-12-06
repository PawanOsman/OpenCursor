/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// The one place that asks providers which models they serve. Both the chat composer and the settings page are
// views over its result, so a refresh in one shows in the other and nothing is fetched twice.
//
// - Raw results are kept per source (a configured provider, an OAuth account kind, the local Ollama daemon) and
//   persisted, so the pickers are filled at startup before any network call returns.
// - The network is asked only when what providers return can change: a provider, key or account changed, an
//   explicit refresh, or a view opened on data older than STALE_MS. Names and options are re-applied locally.
// - Every source has its own timeout; one slow or failing provider never holds back or wipes the others.
// - A transient failure (timeout, network, 408/429/5xx) keeps the last known ids, marked "stale". A permanent one
//   (401/403/404, no key) shows none for that source, marked "error", rather than models that would fail.
import { listModels } from "../agent/provider";
import { logError } from "../logging";
import { ApiKeyPoolError, providerApiKeyPool } from "../agent/provider/apiKeyPool";
import { OAUTH_KINDS } from "../shared/oauthProviders";
import * as oauth from "../agent/oauth";
import * as ollama from "../agent/ollama";
import { FeatureStore, providerEnabled, type ModelDef, type ProviderConfig } from "./featureStore";
import type { SettingsManager } from "./settingsManager";
import { setEmbedModel, setRemoteEmbedModel, EMBED_MODELS } from "../agent/semanticIndex";

/** A source id: a provider id, `__oauth__:<kind>`, or `__ollama__` (the scheme the chat composer's ids use). */
export type SourceId = string;

export interface SourceResult {
  scope: SourceId;
  ids: string[];
  status: "ok" | "stale" | "error";
  error?: string;
  fetchedAt?: number;
  /** Provider endpoint the ids came from (a changed endpoint must not inherit the old endpoint's models). */
  baseUrl?: string;
}

export interface ModelSourceStatus {
  scope: SourceId;
  /** Settings-page provider id: the provider id, `oauth:<kind>` or `ollama`. */
  providerId: string;
  providerName: string;
  status: SourceResult["status"];
  error?: string;
  fetchedAt?: number;
}

export interface AllModels {
  models: string[];
  /** Settings view: bare `id` plus `providerId` (`oauth:<kind>` for accounts) and `scopedId` (the composer id). */
  modelList: ModelDef[];
  /** Raw per-source results (the composer builds its own filtered list from these). */
  sources: SourceResult[];
  status: { refreshing: boolean; sources: ModelSourceStatus[] };
}

export interface ModelRegistryStorage {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void> | Promise<void>;
}

const STORAGE_KEY = "ocursor.modelRegistry.v1";
const SOURCE_TIMEOUT_MS = 10_000;
/** A view opening on older data refreshes in the background. */
export const STALE_MS = 5 * 60_000;
/** A configuration change during a pass queues another; never loop forever on a source that keeps changing. */
const MAX_PASSES = 3;

let deps: { featureStore: FeatureStore; settingsManager: SettingsManager; storage?: ModelRegistryStorage } | null = null;
let sources = new Map<SourceId, SourceResult>();
let cache: AllModels | null = null;
let inflight: Promise<AllModels> | null = null;
let refreshQueued = false;
let lastRefreshAt = 0;
const listeners = new Set<(d: AllModels) => void>();

export function getAllModels(): AllModels | null {
  return cache;
}

export function onAllModels(cb: (d: AllModels) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** True while a network pass is running. */
export function isRefreshing(): boolean {
  return inflight !== null;
}

/** Changes that arrive together (a key saved, its provider updated, an account emitted) share one refresh. */
export const CHANGE_DEBOUNCE_MS = 250;
let changeTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleRefresh(): void {
  if (changeTimer) clearTimeout(changeTimer);
  changeTimer = setTimeout(() => {
    changeTimer = undefined;
    void refreshAllModels({ force: true });
  }, CHANGE_DEBOUNCE_MS);
}

export function initModelRegistry(featureStore: FeatureStore, settingsManager: SettingsManager, storage?: ModelRegistryStorage) {
  deps = { featureStore, settingsManager, storage };
  if (changeTimer) clearTimeout(changeTimer);
  changeTimer = undefined;
  sources = new Map();
  inflight = null;
  refreshQueued = false;
  // Last session's results fill both pickers immediately.
  const stored = storage?.get<{ sources?: SourceResult[] }>(STORAGE_KEY)?.sources;
  if (Array.isArray(stored)) {
    for (const entry of stored) {
      if (entry && typeof entry.scope === "string" && Array.isArray(entry.ids)) sources.set(entry.scope, { ...entry, ids: entry.ids.filter((id) => typeof id === "string") });
    }
  }
  publish();
  // Network only when what providers return can change; names/options (custom models, option values) re-apply locally.
  let lastSources = modelSourcesKey(featureStore);
  let lastLocal = localInputsKey(featureStore);
  featureStore.onDidChange(() => {
    const nextSources = modelSourcesKey(featureStore);
    const nextLocal = localInputsKey(featureStore);
    if (nextSources !== lastSources) {
      lastSources = nextSources;
      lastLocal = nextLocal;
      scheduleRefresh();
    } else if (nextLocal !== lastLocal) {
      lastLocal = nextLocal;
      publish();
    }
  });
  // Account set changes only: a repeated token-refresh error or a login-in-progress update must not refetch.
  let lastAccounts = accountsKey();
  oauth.onOAuthStatus(() => {
    const next = accountsKey();
    if (next === lastAccounts) return;
    lastAccounts = next;
    scheduleRefresh();
  });
  void refreshAllModels({ force: true });
}

export function modelSourcesKey(featureStore: Pick<FeatureStore, "get"> & { sourceEpoch?: number }): string {
  return JSON.stringify([featureStore.get().providers, featureStore.sourceEpoch ?? 0]);
}

function localInputsKey(featureStore: FeatureStore): string {
  const features = featureStore.get();
  return JSON.stringify([features.customModels, features.modelOptions, features.embedModel, features.enabledModels, features.disabledModels]);
}

function accountsKey(): string {
  return JSON.stringify(oauth.getStatus().accounts.map((account) => [account.id, account.kind, account.disabled === true]).sort());
}

export async function applyEmbedModel(id: string): Promise<void> {
  if (!id || EMBED_MODELS.some((m) => m.id === id)) {
    setEmbedModel(id || "minilm");
    return;
  }
  if (!deps) return;
  const def = (cache?.modelList ?? []).find((m) => m.id === id && !String(m.providerId ?? "").startsWith("oauth:"));
  const provider = def && deps.featureStore.get().providers.find((p) => p.id === def.providerId);
  if (!provider) {
    setEmbedModel("minilm"); // provider gone → fall back to local
    return;
  }
  setRemoteEmbedModel({ id, baseUrl: provider.baseUrl, apiKey: "", apiKeyPool: providerApiKeyPool(provider, deps.featureStore, deps.settingsManager) });
}

/**
 * Refresh from the network. Without force, data younger than STALE_MS is served as is (a view opening).
 * Concurrent callers share one pass; a change arriving mid-pass queues one more (bounded).
 */
export function refreshAllModels(opts: { force?: boolean } = {}): Promise<AllModels> {
  if (!opts.force && cache && Date.now() - lastRefreshAt < STALE_MS && !inflight) return Promise.resolve(cache);
  if (inflight) {
    if (opts.force) refreshQueued = true;
    return inflight;
  }
  inflight = (async () => {
    publish(true);
    let passes = 0;
    do {
      refreshQueued = false;
      await fetchSources();
      passes++;
    } while (refreshQueued && passes < MAX_PASSES);
    lastRefreshAt = Date.now();
    return cache!;
  })().catch(() => cache ?? build(false)).finally(() => {
    inflight = null;
    publish(false);
    const em = deps?.featureStore.get().embedModel;
    if (em && !EMBED_MODELS.some((m) => m.id === em)) void applyEmbedModel(em).catch(() => undefined);
  }).then(() => cache!); // the final snapshot (refreshing: false), the one the views got last
  return inflight;
}

/** Replace one provider's ids from a single successful listing (the settings page's per-provider refresh). */
export function updateSourceModels(scope: SourceId, ids: string[], baseUrl?: string): void {
  sources.set(scope, { scope, ids: [...new Set(ids)], status: "ok", fetchedAt: Date.now(), ...(baseUrl ? { baseUrl } : {}) });
  persist();
  publish();
}

/** Timeouts, network failures, 408/425/429 and 5xx are worth keeping the last known list for. */
export function isTransientListingError(error: unknown): boolean {
  const name = (error as { name?: string } | undefined)?.name;
  if (name === "TimeoutError" || name === "AbortError") return true;
  const status = Number((error as { status?: unknown } | undefined)?.status);
  if (Number.isFinite(status) && status > 0) return status === 408 || status === 425 || status === 429 || status >= 500;
  // A pool error without a status is a local configuration problem (no enabled key), not a flaky network.
  if (error instanceof ApiKeyPoolError) return false;
  return true;
}

function failure(scope: SourceId, error: unknown, baseUrl?: string): SourceResult {
  const message = String((error as { message?: unknown } | undefined)?.message ?? error).slice(0, 300) || "Model listing failed";
  const previous = sources.get(scope);
  const sameEndpoint = !baseUrl || previous?.baseUrl === undefined || previous.baseUrl === baseUrl;
  if (isTransientListingError(error) && previous && previous.ids.length && sameEndpoint) {
    return { ...previous, status: "stale", error: message };
  }
  return { scope, ids: [], status: "error", error: message, fetchedAt: previous?.fetchedAt, ...(baseUrl ? { baseUrl } : {}) };
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<T>((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error("Timed out listing models"), { name: "TimeoutError" })), ms); }),
  ]).finally(() => clearTimeout(timer));
}

async function fetchSources(): Promise<void> {
  if (!deps) return;
  const { featureStore, settingsManager } = deps;
  const enabled = featureStore.get().providers.filter(providerEnabled);
  const listProvider = async (p: ProviderConfig): Promise<SourceResult> => {
    try {
      const models = await listModels(p.baseUrl, "", p.kind === "anthropic", { apiKeyPool: providerApiKeyPool(p, featureStore, settingsManager), signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS) });
      return { scope: p.id, ids: [...new Set(models.map((m) => m.id))], status: "ok", fetchedAt: Date.now(), baseUrl: p.baseUrl };
    } catch (error) {
      return failure(p.id, error, p.baseUrl);
    }
  };
  const listOllama = async (): Promise<SourceResult | undefined> => {
    try {
      const models = await withTimeout(ollama.listModels(), SOURCE_TIMEOUT_MS);
      return { scope: "__ollama__", ids: models.map((m) => m.name), status: "ok", fetchedAt: Date.now() };
    } catch (error) {
      // Ollama simply not running is the normal case: keep what it last listed, but say nothing when it never ran.
      const previous = sources.get("__ollama__");
      return previous?.ids.length ? { ...previous, status: "stale", error: String((error as Error)?.message ?? error).slice(0, 300) } : undefined;
    }
  };
  const listAccount = async (kind: (typeof OAUTH_KINDS)[number]): Promise<SourceResult | undefined> => {
    if (!oauth.isConnected(kind)) return undefined;
    const scope = `__oauth__:${kind}`;
    try {
      const ids = await withTimeout(oauth.listOAuthModels(kind, { strict: true }), SOURCE_TIMEOUT_MS);
      return { scope, ids: [...new Set(ids)], status: "ok", fetchedAt: Date.now() };
    } catch (error) {
      const result = failure(scope, error);
      if (result.ids.length) return result;
      // First use, no live list yet: the account's built-in list beats an empty picker.
      try {
        const fallback = await withTimeout(oauth.listOAuthModels(kind), SOURCE_TIMEOUT_MS);
        return { ...result, ids: [...new Set(fallback)], status: fallback.length ? "stale" : "error" };
      } catch {
        return result;
      }
    }
  };
  const results = await Promise.all([
    ...enabled.map(listProvider),
    listOllama(),
    ...OAUTH_KINDS.map(listAccount),
  ]);
  const next = new Map<SourceId, SourceResult>();
  for (const result of results) if (result) next.set(result.scope, result);
  sources = next;
  persist();
  publish(true);
}

function persist(): void {
  try { void Promise.resolve(deps?.storage?.update(STORAGE_KEY, { sources: [...sources.values()] })).catch((error) => logError("modelRegistry.persist", error)); }
  catch (error) { logError("modelRegistry.persist", error); }
}

function sourceLabel(scope: SourceId, providers: ProviderConfig[]): { providerId: string; providerName: string } {
  if (scope === "__ollama__") return { providerId: "ollama", providerName: "Local (Ollama)" };
  if (scope.startsWith("__oauth__:")) {
    const kind = scope.slice("__oauth__:".length) as oauth.OAuthKind;
    return { providerId: `oauth:${kind}`, providerName: oauth.OAUTH_LABEL[kind] ?? kind };
  }
  return { providerId: scope, providerName: providers.find((p) => p.id === scope)?.name ?? scope };
}

function build(refreshing: boolean): AllModels {
  if (!deps) return { models: [], modelList: [], sources: [], status: { refreshing, sources: [] } };
  const { featureStore } = deps;
  const providers = featureStore.get().providers;
  const list: ModelDef[] = [];
  const decorate = (scope: SourceId, id: string, kind: string, providerId: string, providerName: string, scopedId: string): ModelDef | undefined => {
    try {
      return { id, name: featureStore.nameFor(id, kind), kind: kind as ModelDef["kind"], options: featureStore.optionsFor(id, kind), providerId, providerName, scopedId };
    } catch {
      // One bad saved option record must not take every other model down with it.
      return { id, name: id, kind: kind as ModelDef["kind"], providerId, providerName, scopedId };
    }
  };
  for (const result of sources.values()) {
    const { providerId, providerName } = sourceLabel(result.scope, providers);
    if (result.scope === "__ollama__") {
      for (const id of result.ids) { const def = decorate(result.scope, id, "ollama", providerId, providerName, `ollama::${id}`); if (def) list.push(def); }
      continue;
    }
    if (result.scope.startsWith("__oauth__:")) {
      const kind = result.scope.slice("__oauth__:".length);
      for (const id of result.ids) { const def = decorate(result.scope, id, kind, providerId, providerName, `${result.scope}::${id}`); if (def) list.push(def); }
      continue;
    }
    const provider = providers.find((p) => p.id === result.scope);
    if (!provider) continue;
    for (const id of result.ids) { const def = decorate(result.scope, id, provider.kind, providerId, providerName, `${provider.id}::${id}`); if (def) list.push(def); }
  }
  return {
    models: [...new Set(list.map((m) => m.id))],
    modelList: list,
    sources: [...sources.values()],
    status: {
      refreshing,
      sources: [...sources.values()].map((result) => ({ scope: result.scope, ...sourceLabel(result.scope, providers), status: result.status, ...(result.error ? { error: result.error } : {}), ...(result.fetchedAt ? { fetchedAt: result.fetchedAt } : {}) })),
    },
  };
}

function publish(refreshing = inflight !== null): void {
  cache = build(refreshing);
  for (const listener of [...listeners]) {
    try { listener(cache); } catch { /* one broken view must not stop the others */ }
  }
}

/** Map a bare model id to the composer's scoped id (first provider serving it), leaving scoped ids alone. */
export function scopeModelId(id: string): string {
  if (!id || id.includes("::") || id === "auto") return id;
  return cache?.modelList.find((m) => m.id === id)?.scopedId ?? id;
}

/** Test helper: forget all state. */
export function resetModelRegistryForTests(): void {
  if (changeTimer) clearTimeout(changeTimer);
  changeTimer = undefined;
  deps = null;
  sources = new Map();
  cache = null;
  inflight = null;
  refreshQueued = false;
  lastRefreshAt = 0;
  listeners.clear();
}
