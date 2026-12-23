/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Real local semantic codebase index.
// - Embeddings: @huggingface/transformers + onnxruntime-node
//   (Xenova/all-MiniLM-L6-v2, q8) in a worker thread, so inference never blocks
//   the extension host. q8 runs on CPU with a small thread pool; float models
//   try GPU EPs (DML/CUDA/CoreML/WebGPU) first.
// - Chunking: sliding line-window per file (simple, language-agnostic).
//   ponytail: line-window chunking; upgrade to tree-sitter AST chunks when
//   ranking quality on large funcs matters.
// - Store: chunk metadata in JSON + vectors in a packed Float32Array sidecar
//   (`.vec`). Chunk text is NOT kept in memory; snippets are read from disk for
//   the top-k hits only.
//   ponytail: O(n) cosine scan; swap for sqlite-vec/HNSW when repo > ~50k chunks.
// - Incremental: per-file mtime/size/content hash skips unchanged files; per-chunk
//   text hashes reuse vectors for unchanged chunks of an edited file.

import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import * as crypto from "crypto";
import { scanFiles, isPathExcluded } from "./tools/fileScan";
import { Worker } from "worker_threads";
import { importRuntimeDep, resolveRuntimeDepEntry } from "../runtimeDeps";
import { parseAcceleratorId, readableProviderError } from "./embedAccelerators";
import { beginNativeEmbedder, embeddingSuspended, endNativeEmbedder, resumeNativeEmbedder } from "./embedGuard";
import type { ApiKeyPool } from "./provider/apiKeyPool";

// Selectable local embedding models. Add entries here to offer more choices.
export interface EmbedModel {
  id: string;
  name: string;
  repo: string;
  dtype: "fp32" | "fp16" | "q8";
  pooling: "mean" | "last_token";
  dim: number;
}
export const EMBED_MODELS: EmbedModel[] = [
  { id: "minilm", name: "all-MiniLM-L6-v2 (fast, default)", repo: "Xenova/all-MiniLM-L6-v2", dtype: "q8", pooling: "mean", dim: 384 },
];

let activeModel: EmbedModel = EMBED_MODELS[0];

/** Remote (provider API) embedding model, e.g. OpenAI text-embedding-3-small. */
export interface RemoteEmbedConfig {
  id: string;
  baseUrl: string;
  apiKey: string;
  apiKeyPool?: ApiKeyPool;
}
let remoteCfg: RemoteEmbedConfig | null = null;

export function getEmbedModelId(): string {
  return remoteCfg ? remoteCfg.id : activeModel.id;
}

/** Version vector spaces by all settings that affect their meaning, without persisting credentials. */
export function getEmbedFingerprint(): string {
  const config = remoteCfg
    ? { backend: "remote", model: remoteCfg.id, endpoint: remoteCfg.baseUrl.replace(/\/+$/, "") }
    : { backend: "local", ...activeModel };
  return crypto.createHash("sha256").update(JSON.stringify(config)).digest("hex").slice(0, 24);
}

/** Switch to a LOCAL embedding model. Invalidates the loaded extractor (re-index needed). */
export function setEmbedModel(id: string): void {
  const m = EMBED_MODELS.find((x) => x.id === id);
  if (!m) return;
  const changed = remoteCfg !== null || m.id !== activeModel.id;
  remoteCfg = null;
  if (m.id !== activeModel.id) {
    void releaseEmbedder();
    activeModel = m;
  }
  if (changed) {
    memIndex = null; // index built with old model is stale
    memRoot = null; loadInflight.clear();
  }
}

/** Switch to a REMOTE (provider) embedding model via the OpenAI-compatible /embeddings API. */
export function setRemoteEmbedModel(cfg: RemoteEmbedConfig): void {
  if (remoteCfg?.id === cfg.id && remoteCfg.baseUrl === cfg.baseUrl) {
    remoteCfg = cfg; // refresh key silently
    return;
  }
  remoteCfg = cfg;
  void releaseEmbedder();
  memIndex = null;
  memRoot = null; loadInflight.clear();
}

const CHUNK_LINES = 40;
const CHUNK_OVERLAP = 10;
/** Hard cap per chunk so one minified-ish line can't blow up a forward pass. */
const MAX_CHUNK_CHARS = 4000;
/** Texts per embedder forward pass, and the char budget that also closes a batch. */
const EMBED_BATCH_TEXTS = 24;
const EMBED_BATCH_CHARS = 24_000;
/** Status pushes to the UI are coalesced to this interval during builds. */
const STATUS_THROTTLE_MS = 300;
/**
 * Index is persisted at most this often mid-build (plus once at the end). Every save hashes and rewrites the
 * whole vector matrix on the host thread, so a long build must not do it every few seconds.
 */
const SAVE_THROTTLE_MS = 30_000;
/** Yield to the event loop at least this often so the extension host stays live. */
const YIELD_EVERY_MS = 40;
/** Snippet length hydrated per search hit. */
const SNIPPET_MAX_CHARS = 2000;
/** Bound the resident matrix independently of workspace size or remote dimensions. */
const MAX_VECTOR_BYTES = 64 * 1024 * 1024;
const MAX_INDEX_CHUNKS = 50_000;
const MAX_METADATA_BYTES = 16 * 1024 * 1024;
const EMBED_IDLE_MS = 60_000;
/** Background batches wait until the editor has been quiet this long... */
const USER_QUIET_MS = 1_500;
/** ...but never longer than this per batch, so indexing still progresses. */
const USER_DEFER_MAX_MS = 10_000;
/** Snapshots above this size are written after a quiet period instead of per save. */
const IMMEDIATE_SAVE_BYTES = 4 * 1024 * 1024;
const DEFERRED_SAVE_MS = 15_000;
/** Source / doc extensions worth embedding. No binaries, lockfiles, or assets. */
const EMBED_EXTS = new Set([
  ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".pyi", ".rs", ".go", ".java", ".kt", ".kts", ".scala",
  ".c", ".h", ".cpp", ".cc", ".cxx", ".hpp", ".hh", ".cs",
  ".rb", ".php", ".swift", ".m", ".mm",
  ".vue", ".svelte", ".astro",
  ".css", ".scss", ".less", ".sass",
  ".html", ".htm", ".sql", ".graphql", ".gql",
  ".md", ".mdx", ".rst", ".txt",
  ".sh", ".bash", ".zsh", ".ps1", ".bat", ".cmd",
  ".toml", ".yaml", ".yml", ".ini", ".cfg", ".conf",
  ".json", ".jsonc",
  ".proto", ".thrift", ".r", ".lua", ".ex", ".exs", ".erl", ".hs", ".clj", ".cljs",
  ".zig", ".nim", ".dart", ".tf", ".hcl",
]);
/** Path segment names to never index (modules, build, caches, VCS). */
const SKIP_DIR_SEGMENTS = new Set([
  "node_modules", ".git", "dist", "out", "build", ".next", ".nuxt", ".output",
  ".turbo", ".cache", "coverage", ".venv", "venv", "__pycache__", ".tox",
  ".mypy_cache", ".pytest_cache", ".ruff_cache", "target", "vendor", "Pods",
  ".gradle", ".idea", ".vscode", "bower_components", "jspm_packages",
  ".pnpm-store", ".yarn", "site-packages", ".svn", ".hg", ".hgcheck",
  "DerivedData", "xcuserdata", ".terraform", ".serverless", ".parcel-cache",
  ".svelte-kit", ".angular", "storybook-static", "cypress", "playwright-report",
  "test-results", ".nyc_output", "htmlcov",
]);
/** Exact basenames that are never source to embed. */
const SKIP_BASENAMES = new Set([
  "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "bun.lock",
  "composer.lock", "Cargo.lock", "Gemfile.lock", "poetry.lock", "Pipfile.lock",
  "go.sum", "flake.lock", "uv.lock",
  ".DS_Store", "Thumbs.db", "desktop.ini",
  "LICENSE", "LICENSE.txt", "LICENSE.md", "COPYING", "CHANGELOG.md", "CHANGELOG",
]);
const MAX_FILE_BYTES = 512 * 1024;

/** Chunk location in the workspace. Text lives on disk, not here. */
export interface Chunk {
  path: string; // workspace-relative, posix
  start: number; // 1-based, inclusive
  end: number; // 1-based, inclusive
  /** Short hash of the embedded chunk text; lets edits reuse unchanged vectors. */
  hash?: string;
}

/**
 * In-memory index. Vectors are one packed Float32Array (`vecs`) whose row i
 * belongs to `metas[i]`, which keeps ~8x less memory than an array of number[]
 * and makes the cosine scan a contiguous walk.
 */
interface IndexData {
  fingerprint: string;
  model: string;
  dim: number;
  files: Record<string, string>; // relPath -> mtime:size:content SHA-256
  metas: Chunk[];
  vecs: Float32Array; // capacity may exceed count * dim
  count: number; // rows in use
  /** Row numbers per file path, built on first use and kept current by pushChunk/removeRows; undefined = rebuild lazily. */
  byPath?: Map<string, number[]>;
}

interface MetaFile {
  v: 3;
  checksum: string;
  fingerprint: string;
  model: string;
  dim: number;
  files: Record<string, string>;
  metas: ([string, number, number] | [string, number, number, string])[]; // [path, start, end, hash?] — compact on disk
}

let storageDir: string | undefined;
export function setIndexStorageDir(dir: string): void {
  if (dir !== storageDir) localSuspended = undefined;
  storageDir = dir;
}

// ---- Embedder (lazy, singleton) ----
// The user picks the device (Settings → Indexing): CPU by default, or one GPU.
// The choice matters: DirectML on an integrated GPU measured 45.7 s for 20
// batches of all-MiniLM-L6-v2 q8, ~11 s on CPU, and 1.6–3.1 s on discrete
// NVIDIA cards in the same machine — so a GPU is never picked implicitly.
let acceleratorId = "cpu";
let acceleratorName = "CPU";
/** Why the selected GPU could not be used (the embedder then runs on CPU). */
let acceleratorError: string | undefined;

/** One device to try: transformers' `device` plus the ORT provider pinned to the chosen adapter. */
interface DeviceAttempt { device: string; executionProviders?: Record<string, unknown>[] }

function embedDeviceAttempts(): DeviceAttempt[] {
  const { backend, deviceId } = parseAcceleratorId(acceleratorId);
  const cpu: DeviceAttempt = { device: "cpu" };
  if (backend === "dml" || backend === "cuda") {
    return [{ device: backend, executionProviders: [{ name: backend, deviceId }] }, cpu];
  }
  if (backend === "coreml") return [{ device: "coreml" }, cpu];
  return [cpu];
}

/** Select the embedding device ("cpu", "dml:1", "cuda:0", "coreml"). Reloads the session if it changed. */
export function setEmbedAccelerator(id: string | undefined, name?: string): void {
  const next = parseAcceleratorId(id).backend === "cpu" ? "cpu" : id!;
  acceleratorName = next === "cpu" ? "CPU" : name || acceleratorName;
  if (next === acceleratorId) return;
  acceleratorId = next;
  acceleratorError = undefined;
  // CUDA's default order is fastest-first; nvidia-smi (the picker) lists PCI order.
  if (parseAcceleratorId(next).backend === "cuda") process.env.CUDA_DEVICE_ORDER ??= "PCI_BUS_ID";
  // Vectors stay compatible across devices, so only the session is replaced.
  void releaseEmbedder();
}

export function getEmbedAcceleratorId(): string {
  return acceleratorId;
}

/**
 * ORT defaults to one intra-op thread per core, which saturates the machine.
 * Background indexing gets roughly a quarter of the logical cores (two on a
 * typical 4-core/8-thread laptop): fewer threads also cost less total CPU per
 * batch (measured 7.2 s CPU with 2 threads vs 10.3 s with 4 for the same work).
 */
export function cpuThreadBudget(cores = os.cpus()?.length || 1): number {
  return Math.max(1, Math.min(4, Math.floor(Math.max(1, cores) / 4)));
}

/** Session options for every EP: GPU sessions still run fallback kernels on CPU threads. */
function embedSessionOptions(): Record<string, unknown> {
  return { intraOpNumThreads: cpuThreadBudget(), interOpNumThreads: 1, executionMode: "sequential" };
}

/** A loaded embedding session, in a worker thread or (fallback) in-process. */
interface Embedder {
  device: string;
  /** Set when the selected GPU failed to load and the session fell back to CPU. */
  fallbackError?: string;
  /** False once a worker crashed or exited; the next call loads a new one. */
  alive(): boolean;
  run(texts: string[]): Promise<number[][]>;
  dispose(): Promise<void>;
}

/**
 * onnxruntime-node runs inference synchronously on the calling thread, so an
 * in-process session freezes the extension host for the whole forward pass
 * (measured 570 ms per 24-chunk batch on a fast desktop CPU, seconds on a
 * low-end laptop). The worker owns the native session; the host only posts
 * texts and receives a transferred Float32Array.
 */
const EMBED_WORKER_SOURCE = `
const { parentPort, workerData } = require("worker_threads");
let pipe = null, device = null, firstErr;
const ready = (async () => {
  const t = await import(workerData.entry);
  t.env.allowRemoteModels = true;
  t.env.cacheDir = workerData.cacheDir;
  let lastErr;
  for (const a of workerData.devices) {
    try {
      const sessionOptions = a.executionProviders ? { ...workerData.sessionOptions, executionProviders: a.executionProviders } : workerData.sessionOptions;
      pipe = await t.pipeline("feature-extraction", workerData.repo, { dtype: workerData.dtype, device: a.device, session_options: sessionOptions });
      device = a.device;
      return;
    } catch (e) { lastErr = e; firstErr = firstErr || String((e && e.message) || e); }
  }
  throw lastErr || new Error("no embedder device available");
})();
ready.then(
  () => parentPort.postMessage({ type: "ready", device, fallbackError: device === workerData.devices[0].device ? undefined : firstErr }),
  (e) => parentPort.postMessage({ type: "failed", error: String((e && e.message) || e) }),
);
parentPort.on("message", async (m) => {
  if (m.type === "dispose") {
    try { await ready; if (pipe && pipe.dispose) await pipe.dispose(); } catch {}
    parentPort.postMessage({ type: "disposed" });
    return;
  }
  let out;
  try {
    await ready;
    out = await pipe(m.texts, { pooling: workerData.pooling, normalize: true });
    const data = new Float32Array(out.data);
    parentPort.postMessage({ type: "result", id: m.id, dims: out.dims, data }, [data.buffer]);
  } catch (e) {
    parentPort.postMessage({ type: "result", id: m.id, error: String((e && e.message) || e) });
  } finally {
    try { if (out && out.dispose) out.dispose(); } catch {}
  }
});
`;

async function createWorkerEmbedder(m: EmbedModel, cacheDir: string): Promise<Embedder> {
  const entry = await resolveRuntimeDepEntry("@huggingface/transformers");
  const worker = new Worker(EMBED_WORKER_SOURCE, {
    eval: true,
    workerData: { entry, cacheDir, repo: m.repo, dtype: m.dtype, pooling: m.pooling, devices: embedDeviceAttempts(), sessionOptions: embedSessionOptions() },
  });
  worker.unref();
  const pending = new Map<number, { resolve: (v: number[][]) => void; reject: (e: Error) => void }>();
  let nextId = 0;
  let dead: Error | null = null;
  let onDisposed: (() => void) | null = null;
  let settleReady!: { resolve: (ready: { device: string; fallbackError?: string }) => void; reject: (e: Error) => void };
  const ready = new Promise<{ device: string; fallbackError?: string }>((resolve, reject) => { settleReady = { resolve, reject }; });
  const fail = (error: Error) => {
    if (dead) return;
    dead = error;
    settleReady.reject(error);
    for (const p of pending.values()) p.reject(error);
    pending.clear();
    onDisposed?.();
  };
  worker.on("message", (msg: any) => {
    if (msg?.type === "ready") settleReady.resolve({ device: String(msg.device), fallbackError: msg.fallbackError ? String(msg.fallbackError) : undefined });
    else if (msg?.type === "failed") fail(new Error(msg.error));
    else if (msg?.type === "disposed") onDisposed?.();
    else if (msg?.type === "result") {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) return p.reject(new Error(msg.error));
      const [rows, dim] = msg.dims as number[];
      const data = msg.data as Float32Array;
      const out: number[][] = [];
      for (let r = 0; r < rows; r++) out.push(Array.from(data.subarray(r * dim, (r + 1) * dim)));
      p.resolve(out);
    }
  });
  worker.on("error", (e) => fail(e instanceof Error ? e : new Error(String(e))));
  worker.on("exit", (code) => fail(new Error(`embedding worker exited (${code})`)));
  let loaded: { device: string; fallbackError?: string };
  try {
    loaded = await ready;
  } catch (e) {
    void worker.terminate();
    throw e;
  }
  return {
    device: loaded.device,
    fallbackError: loaded.fallbackError,
    alive: () => !dead,
    run(texts) {
      if (dead) return Promise.reject(dead);
      const id = ++nextId;
      return new Promise<number[][]>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker.postMessage({ type: "embed", id, texts });
      });
    },
    async dispose() {
      if (!dead) {
        // Let the session free native memory, but never wait on a wedged worker.
        await new Promise<void>((resolve) => {
          onDisposed = resolve;
          worker.postMessage({ type: "dispose" });
          setTimeout(resolve, 2_000).unref?.();
        });
      }
      dead ??= new Error("embedder disposed");
      await worker.terminate().catch(() => 0);
    },
  };
}

/** Same session in the extension host. Used when worker threads are unavailable. */
async function createInProcessEmbedder(m: EmbedModel, cacheDir: string): Promise<Embedder> {
  const t = await importRuntimeDep("@huggingface/transformers");
  t.env.allowRemoteModels = true;
  t.env.cacheDir = cacheDir;
  // ORT often fails hard if a provider's libs are missing, so probe one device
  // at a time instead of device:"auto".
  let lastErr: unknown;
  let firstErr: string | undefined;
  const attempts = embedDeviceAttempts();
  for (const { device, executionProviders } of attempts) {
    try {
      const sessionOptions = executionProviders ? { ...embedSessionOptions(), executionProviders } : embedSessionOptions();
      const pipe = await t.pipeline("feature-extraction", m.repo, { dtype: m.dtype, device, session_options: sessionOptions });
      return {
        device,
        fallbackError: device === attempts[0].device ? undefined : firstErr,
        alive: () => true,
        async run(texts) {
          let out: any;
          try {
            out = await pipe(texts, { pooling: m.pooling, normalize: true });
            return (out.tolist ? out.tolist() : out) as number[][];
          } finally {
            try { out?.dispose?.(); } catch {}
          }
        },
        async dispose() { await pipe?.dispose?.(); },
      };
    } catch (e) {
      lastErr = e;
      firstErr ??= e instanceof Error ? e.message : String(e);
      console.warn(`[semanticIndex] embedder device "${device}" unavailable, trying next…`);
    }
  }
  throw lastErr ?? new Error("no embedder device available");
}

let extractorP: Promise<Embedder | null> | null = null;
let embedDevice: string | null = null;
/** True while a session is being created (model download/load), for the status line. */
let embedderLoading = false;
let localOperation: Promise<unknown> = Promise.resolve();
let embedIdleTimer: ReturnType<typeof setTimeout> | null = null;
/** Set once a worker cannot start at all; later loads go straight to in-process. */
let workerUnavailable = false;

/** Native sessions are shared by background indexing, documentation and chat search. */
function withLocalOperation<T>(operation: () => Promise<T>): Promise<T> {
  const result = localOperation.then(operation);
  localOperation = result.catch(() => {});
  return result;
}

function clearEmbedIdleTimer(): void {
  if (embedIdleTimer) clearTimeout(embedIdleTimer);
  embedIdleTimer = null;
}

function scheduleEmbedRelease(): void {
  clearEmbedIdleTimer();
  embedIdleTimer = setTimeout(() => { void releaseEmbedder(); }, EMBED_IDLE_MS);
  embedIdleTimer.unref?.();
}

/** Device the live embedder is using (null until first load). */
export function getEmbedDevice(): string | null {
  return embedDevice;
}

/** Shown in Settings > Indexing while the crash-loop guard keeps the local model unloaded. */
export const EMBED_SUSPENDED_REASON = "Local indexing is off: the editor's extension process stopped unexpectedly twice while the local embedding model was loaded. Chat and text search still work. Switch indexing off and on again to retry.";

/** Local embedding is held back by the crash-loop guard (see embedGuard.ts). Read once per host, then kept in memory. */
let localSuspended: boolean | undefined;
const suspendedSubs = new Set<() => void>();

export function isLocalEmbeddingSuspended(): boolean {
  if (remoteCfg || !storageDir) return false;
  return (localSuspended ??= embeddingSuspended(storageDir));
}

/** Called once per host when the guard first holds local embedding back. */
export function onLocalEmbeddingSuspended(fn: () => void): () => void {
  suspendedSubs.add(fn);
  return () => suspendedSubs.delete(fn);
}

function markSuspended(): void {
  const first = localSuspended !== true;
  localSuspended = true;
  if (memRoot) emitStatus(memRoot);
  if (first) for (const fn of suspendedSubs) { try { fn(); } catch { /* a listener must not break indexing */ } }
}

/** The user chose to try the local model again. */
export function resumeLocalEmbedding(): void {
  if (storageDir) resumeNativeEmbedder(storageDir);
  localSuspended = false;
  if (memRoot) emitStatus(memRoot);
}

/** The host is shutting down: this process no longer holds a native session, so it must not count as a crash. */
export function noteEmbedderShutdown(): void {
  if (storageDir && extractorP) endNativeEmbedder(storageDir, false);
}

// An orderly exit (window closed, reload, quit) runs this; a native crash or an abort does not, which is the point.
let exitHookSet = false;
function setExitHook(): void {
  if (exitHookSet) return;
  exitHookSet = true;
  process.once("exit", noteEmbedderShutdown);
}

async function getExtractor(): Promise<Embedder | null> {
  if (!storageDir) return null;
  if (!extractorP) {
    // Record that native code is about to load; a host that dies with it loaded is noticed by the next one.
    if (localSuspended === true || !beginNativeEmbedder(storageDir)) { markSuspended(); return null; }
    localSuspended = false;
    setExitHook();
    const guardDir = storageDir;
    const m = activeModel;
    const cacheDir = path.join(storageDir, "models");
    embedderLoading = true;
    if (memRoot) emitStatus(memRoot);
    extractorP = (async () => {
      let ex: Embedder | null = null;
      if (!workerUnavailable) {
        try {
          ex = await createWorkerEmbedder(m, cacheDir);
        } catch (e) {
          console.warn("[semanticIndex] embedding worker unavailable, using the extension host:", e);
          workerUnavailable = true;
        }
      }
      ex ??= await createInProcessEmbedder(m, cacheDir);
      embedDevice = ex.device;
      acceleratorError = ex.fallbackError ? readableProviderError(ex.fallbackError) : undefined;
      console.log(`[semanticIndex] embedder on ${ex.device} (${m.id})${acceleratorError ? ` (selected GPU unavailable: ${acceleratorError})` : ""}`);
      embedderLoading = false;
      // UI may already be open; push device once the pipeline is ready.
      if (memRoot) emitStatus(memRoot);
      return ex;
    })().catch((e) => {
      console.error("[semanticIndex] embedder load failed:", e);
      endNativeEmbedder(guardDir, false);
      extractorP = null;
      embedDevice = null;
      embedderLoading = false;
      if (memRoot) emitStatus(memRoot);
      return null;
    });
  }
  return extractorP;
}

/** Free an idle/replaced ONNX session after its in-flight inference finishes. */
export async function releaseEmbedder(): Promise<void> {
  clearEmbedIdleTimer();
  await withLocalOperation(async () => {
    clearEmbedIdleTimer();
    const p = extractorP;
    extractorP = null;
    embedDevice = null;
    if (!p) return;
    try {
      const ex = await p;
      await ex?.dispose();
    } catch {}
    // Still running after the native session was torn down: the teardown is safe on this machine.
    if (storageDir) endNativeEmbedder(storageDir, true);
    if (memRoot) emitStatus(memRoot);
  });
}

/** Embed via a provider's OpenAI-compatible /embeddings endpoint. */
async function embedRemote(texts: string[], parentSignal?: AbortSignal): Promise<number[][] | null> {
  const cfg = remoteCfg;
  if (!cfg) return null;
  const deadline = AbortSignal.timeout(30_000);
  const signal = parentSignal ? AbortSignal.any([parentSignal, deadline]) : deadline;
  try {
    const request = async (apiKey: string): Promise<number[][]> => {
      const res = await fetch(`${cfg.baseUrl.replace(/\/$/, "")}/embeddings`, {
        method: "POST",
        signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model: cfg.id, input: texts }),
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        const retryAfter = res.headers.get("retry-after");
        const retryAfterMs = retryAfter ? (/^\d+(?:\.\d+)?$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now()) : undefined;
        throw Object.assign(new Error(`Embedding request failed (HTTP ${res.status}).`), { status: res.status, retryAfterMs });
      }
      const json: any = await res.json();
      const vecs: number[][] = json.data.sort((a: any, b: any) => a.index - b.index).map((d: any) => d.embedding);
      // Normalize (cosine expects unit vectors; some APIs don't normalize).
      return vecs.map((v) => {
        let n = 0;
        for (const x of v) n += x * x;
        n = Math.sqrt(n) || 1;
        return v.map((x) => x / n);
      });
    };
    return cfg.apiKeyPool
      ? await cfg.apiKeyPool.request(credential => request(credential.apiKey), { apiBaseUrl: cfg.baseUrl, signal })
      : await request(cfg.apiKey);
  } catch (e) {
    parentSignal?.throwIfAborted();
    console.error("[semanticIndex] remote embed failed:", e);
    return null;
  }
}

async function embed(texts: string[], signal?: AbortSignal): Promise<number[][] | null> {
  signal?.throwIfAborted();
  if (remoteCfg) return embedRemote(texts, signal);
  const fingerprint = getEmbedFingerprint();
  return withLocalOperation(async () => {
    signal?.throwIfAborted();
    if (fingerprint !== getEmbedFingerprint()) return null;
    clearEmbedIdleTimer();
    let ex: Embedder | null = null;
    try {
      ex = await getExtractor();
      signal?.throwIfAborted();
      if (!ex || fingerprint !== getEmbedFingerprint()) return null;
      const vecs = await ex.run(texts);
      signal?.throwIfAborted();
      return vecs;
    } finally {
      // A crashed worker is replaced on the next call instead of failing forever.
      if (ex && !ex.alive() && extractorP) { extractorP = null; embedDevice = null; }
      if (extractorP) scheduleEmbedRelease();
    }
  });
}

export async function embedQuery(q: string): Promise<number[] | null> {
  const r = await embed([q]);
  return r ? r[0] : null;
}

/** Batch-embed arbitrary texts with the active local model (docs index reuses this). */
export async function embedTexts(texts: string[], signal?: AbortSignal): Promise<number[][] | null> {
  return embed(texts, signal);
}

// ---- Index lifecycle ----
/** Stable workspace key so Windows drive-letter case / trailing slashes don't orphan the index. */
function normRoot(root: string): string {
  const r = path.resolve(root);
  return process.platform === "win32" ? r.toLowerCase() : r;
}

function indexBase(root: string): string {
  const id = crypto.createHash("sha1").update(normRoot(root)).digest("hex").slice(0, 16);
  const mid = getEmbedFingerprint();
  return path.join(storageDir!, `index-${id}-${mid}`);
}
function metaPath(root: string): string {
  return `${indexBase(root)}.json`;
}
function vecPath(root: string): string {
  return `${indexBase(root)}.vec`;
}

let memIndex: IndexData | null = null;
let memRoot: string | null = null; // normRoot key
let indexingEnabled = true;

export function setIndexingEnabled(on: boolean): void {
  indexingEnabled = on;
  if (!on) {
    cancelDeferredSave(); // the next build re-detects unsaved changes by mtime
    // Drop the ONNX session and the vector matrix; both are large and idle now.
    void releaseEmbedder();
    memIndex = null;
    memRoot = null; loadInflight.clear();
    pendingUpserts.clear();
    pendingDeletes.clear();
  }
}

export function isIndexingEnabled(): boolean {
  return indexingEnabled;
}

function activeDim(): number {
  return remoteCfg ? 0 : activeModel.dim; // remote dim is discovered on first embed
}

function emptyIndex(): IndexData {
  return { fingerprint: getEmbedFingerprint(), model: getEmbedModelId(), dim: activeDim(), files: {}, metas: [], vecs: new Float32Array(0), count: 0 };
}

/** Grow the packed matrix geometrically so pushes stay amortized O(1). */
function reserve(idx: IndexData, rows: number): void {
  if (!idx.dim) return;
  const need = rows * idx.dim;
  if (idx.vecs.length >= need) return;
  const maxValues = Math.floor(MAX_VECTOR_BYTES / 4);
  if (rows > MAX_INDEX_CHUNKS || need > maxValues) throw new Error("Semantic index memory limit reached.");
  const next = new Float32Array(Math.min(maxValues, Math.max(need, Math.max(idx.vecs.length * 2, 256 * idx.dim))));
  next.set(idx.vecs.subarray(0, idx.count * idx.dim));
  idx.vecs = next;
}

/** Rows of each file, so per-file work never scans every chunk of the index. */
function pathRows(idx: IndexData): Map<string, number[]> {
  if (idx.byPath) return idx.byPath;
  const map = new Map<string, number[]>();
  for (let r = 0; r < idx.count; r++) {
    const rows = map.get(idx.metas[r].path);
    if (rows) rows.push(r); else map.set(idx.metas[r].path, [r]);
  }
  return idx.byPath = map;
}

function pushChunk(idx: IndexData, meta: Chunk, vec: number[]): void {
  if (!idx.dim) idx.dim = vec.length;
  if (vec.length !== idx.dim) return;
  reserve(idx, idx.count + 1);
  idx.vecs.set(vec, idx.count * idx.dim);
  idx.metas.push(meta);
  const rows = idx.byPath?.get(meta.path);
  if (rows) rows.push(idx.count); else idx.byPath?.set(meta.path, [idx.count]);
  idx.count++;
}

/**
 * Remove one file's rows by moving the last rows into the holes: O(rows removed) instead of
 * shifting (and re-copying) the whole matrix, which is up to 64 MB, for every changed file.
 * Row order is not significant to search, only a row's own vector and meta.
 */
function removeRows(idx: IndexData, rel: string): void {
  const map = pathRows(idx);
  const rows = map.get(rel);
  map.delete(rel);
  if (!rows?.length) return;
  const doomed = new Set(rows);
  const dim = idx.dim;
  let end = idx.count;
  for (const hole of [...rows].sort((a, b) => a - b)) {
    while (end > 0 && doomed.has(end - 1)) end--;
    if (hole >= end) break;
    const last = end - 1;
    idx.vecs.copyWithin(hole * dim, last * dim, (last + 1) * dim);
    const moved = idx.metas[last];
    idx.metas[hole] = moved;
    const movedRows = map.get(moved.path);
    if (movedRows) movedRows[movedRows.indexOf(last)] = hole;
    doomed.delete(hole); // now holds a live row: the tail trim above must stop at it
    end--;
  }
  idx.metas.length = end;
  idx.count = end;
}

/**
 * Drop every row whose path fails `keep`, compacting the matrix in place.
 * One pass, no reallocation — used for single-file updates and full sweeps.
 */
function retainChunks(idx: IndexData, keep: (rel: string) => boolean): void {
  if (!idx.count) return;
  const dim = idx.dim;
  let w = 0;
  const metas: Chunk[] = [];
  for (let r = 0; r < idx.count; r++) {
    const m = idx.metas[r];
    if (!keep(m.path)) continue;
    if (w !== r) idx.vecs.copyWithin(w * dim, r * dim, (r + 1) * dim);
    metas.push(m);
    w++;
  }
  idx.metas = metas;
  idx.count = w;
  idx.byPath = undefined;
}

function dropPath(idx: IndexData, rel: string): void {
  if (!idx.files[rel]) return;
  removeRows(idx, rel);
}

async function readLegacyIndex(root: string): Promise<IndexData | null> {
  // v1 stored everything (including per-chunk text and number[] vectors) in the
  // JSON file. Convert once, then persist in the v2 packed format.
  try {
    if ((await fs.stat(metaPath(root))).size > MAX_METADATA_BYTES) return null;
    const raw = await fs.readFile(metaPath(root), "utf8");
    const parsed: any = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.chunks)) return null;
    if (parsed.fingerprint !== getEmbedFingerprint()) return null;
    const idx = emptyIndex();
    idx.files = parsed.files && typeof parsed.files === "object" ? parsed.files : {};
    reserve(idx, parsed.chunks.length);
    for (const c of parsed.chunks) {
      if (!c?.path || !Array.isArray(c.vec)) continue;
      pushChunk(idx, { path: c.path, start: c.start, end: c.end }, c.vec);
    }
    return idx;
  } catch {
    return null;
  }
}

/** In-flight loads per root: concurrent callers share one read and one IndexData object. */
const loadInflight = new Map<string, Promise<IndexData>>();

function load(root: string): Promise<IndexData> {
  const key = normRoot(root);
  if (memIndex && memRoot === key && memIndex.fingerprint === getEmbedFingerprint()) return Promise.resolve(memIndex);
  const running = loadInflight.get(key);
  if (running) return running;
  const p = loadFromDisk(root, key).finally(() => { if (loadInflight.get(key) === p) loadInflight.delete(key); });
  loadInflight.set(key, p);
  return p;
}

async function loadFromDisk(root: string, key: string): Promise<IndexData> {
  // memIndex and memRoot are only assigned together, after the read finished,
  // so a slower load of another root can never leave them naming different roots.
  const adopt = (idx: IndexData): IndexData => { memIndex = idx; memRoot = key; return idx; };
  try {
    if ((await fs.stat(metaPath(root))).size > MAX_METADATA_BYTES) throw new Error("Index metadata exceeds its memory budget.");
    const raw = await fs.readFile(metaPath(root), "utf8");
    const meta = JSON.parse(raw) as MetaFile;
    if (meta?.v === 3 && meta.fingerprint === getEmbedFingerprint() && Array.isArray(meta.metas)) {
      if (meta.metas.length > MAX_INDEX_CHUNKS || (await fs.stat(vecPath(root))).size > MAX_VECTOR_BYTES) throw new Error("Index exceeds its memory budget.");
      const buf = await fs.readFile(vecPath(root));
      if (crypto.createHash("sha256").update(buf).digest("hex") !== meta.checksum) throw new Error("Incomplete index snapshot");
      const dim = meta.dim || activeDim();
      if (!Number.isSafeInteger(dim) || dim < 1 || dim > 8192) throw new Error("Invalid index dimensions.");
      const rows = dim ? Math.min(meta.metas.length, Math.floor(buf.byteLength / (dim * 4))) : 0;
      const vecs = new Float32Array(rows * dim);
      // Copy out of the Buffer: its byteOffset may be unaligned for Float32.
      Buffer.from(vecs.buffer).set(buf.subarray(0, rows * dim * 4));
      return adopt({
        fingerprint: meta.fingerprint,
        model: meta.model,
        dim,
        files: meta.files || {},
        metas: meta.metas.slice(0, rows).map(([p, s, e, h]) => (typeof h === "string" ? { path: p, start: s, end: e, hash: h } : { path: p, start: s, end: e })),
        vecs,
        count: rows,
      });
    }
  } catch {}
  const migrated = await readLegacyIndex(root);
  const idx = adopt(migrated ?? emptyIndex());
  if (migrated) await save(root, migrated);
  return idx;
}

async function save(root: string, idx: IndexData): Promise<void> {
  if (deferredSave?.idx === idx) cancelDeferredSave();
  if (!storageDir || idx.fingerprint !== getEmbedFingerprint()) return;
  await fs.mkdir(storageDir, { recursive: true });
  if (idx.fingerprint !== getEmbedFingerprint()) return;
  const vectorDestination = vecPath(root), metadataDestination = metaPath(root);
  const rows = idx.count * idx.dim;
  const bytes = Buffer.from(idx.vecs.buffer, 0, rows * 4);
  const meta: MetaFile = {
    v: 3,
    checksum: crypto.createHash("sha256").update(bytes).digest("hex"),
    fingerprint: idx.fingerprint,
    model: idx.model,
    dim: idx.dim,
    files: idx.files,
    metas: idx.metas.map((m) => (m.hash ? [m.path, m.start, m.end, m.hash] : [m.path, m.start, m.end])),
  };
  const suffix = `.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await fs.writeFile(vectorDestination + suffix, bytes);
    await fs.writeFile(metadataDestination + suffix, JSON.stringify(meta), "utf8");
    await fs.rename(vectorDestination + suffix, vectorDestination);
    await fs.rename(metadataDestination + suffix, metadataDestination);
  } finally {
    await Promise.all([fs.rm(vectorDestination + suffix, { force: true }), fs.rm(metadataDestination + suffix, { force: true })]);
  }
  // Do not displace another root's loaded index (a deferred save of folder A
  // finishing after a switch to folder B must not make B's status read A's data).
  const key = normRoot(root);
  if (indexingEnabled && idx.fingerprint === getEmbedFingerprint() && (memRoot === null || memRoot === key || memIndex === null)) { memIndex = idx; memRoot = key; }
}

/**
 * Every snapshot rewrites and hashes the whole vector matrix (up to 64 MB). A
 * watcher burst on a large index (auto-save while typing) would do that every
 * second, so large snapshots are coalesced; the in-memory index stays current
 * and an unsaved update is simply re-detected by mtime on the next build.
 */
let deferredSave: { root: string; idx: IndexData; timer: ReturnType<typeof setTimeout> } | null = null;

function cancelDeferredSave(): void {
  if (deferredSave) clearTimeout(deferredSave.timer);
  deferredSave = null;
}

async function persist(root: string, idx: IndexData): Promise<void> {
  if (idx.count * idx.dim * 4 <= IMMEDIATE_SAVE_BYTES) return save(root, idx);
  if (deferredSave && deferredSave.idx !== idx) await flushIndexSave();
  if (deferredSave) clearTimeout(deferredSave.timer);
  const timer = setTimeout(() => { void flushIndexSave().catch((e) => console.error("[semanticIndex] deferred save failed:", e)); }, DEFERRED_SAVE_MS);
  timer.unref?.();
  deferredSave = { root, idx, timer };
}

/** Write any coalesced snapshot now (deactivate / dispose). */
export async function flushIndexSave(): Promise<void> {
  const pending = deferredSave;
  cancelDeferredSave();
  if (pending && indexingEnabled) await save(pending.root, pending.idx);
}

/** Load persisted index into memory (no embed work). Call on activate so status/UI show prior work. */
export async function warmIndex(root: string): Promise<IndexStatus> {
  if (!storageDir || !root || !indexingEnabled) return getStatus(root);
  await load(root);
  emitStatus(root);
  return getStatus(root);
}

function chunkFile(text: string): { start: number; end: number; text: string }[] {
  const lines = text.split("\n");
  const out: { start: number; end: number; text: string }[] = [];
  for (let i = 0; i < lines.length; i += CHUNK_LINES - CHUNK_OVERLAP) {
    const slice = lines.slice(i, i + CHUNK_LINES);
    const body = slice.join("\n").trim();
    if (body) {
      out.push({
        start: i + 1,
        end: Math.min(i + CHUNK_LINES, lines.length),
        text: body.length > MAX_CHUNK_CHARS ? body.slice(0, MAX_CHUNK_CHARS) : body,
      });
    }
    if (i + CHUNK_LINES >= lines.length) break;
  }
  return out;
}

function chunkHash(text: string): string {
  return crypto.createHash("sha1").update(text).digest("hex").slice(0, 16);
}

let lastUserActivity = 0;
/**
 * Typing, or an agent turn streaming, marks the editor busy. Background
 * embedding batches then wait for a short quiet period so they don't compete
 * for CPU with the user's foreground work. Queries are never delayed.
 */
export function noteUserActivity(): void {
  lastUserActivity = Date.now();
}

async function waitForUserQuiet(): Promise<void> {
  const started = Date.now();
  for (;;) {
    const quietFor = Date.now() - lastUserActivity;
    const waited = Date.now() - started;
    if (quietFor >= USER_QUIET_MS || waited >= USER_DEFER_MAX_MS) return;
    await new Promise<void>((r) => setTimeout(r, Math.min(USER_QUIET_MS - quietFor, USER_DEFER_MAX_MS - waited)));
  }
}

let indexing = false;
export function isIndexing(): boolean {
  return indexing;
}

/**
 * Session-only pause (unlike "Enable Indexing", nothing is persisted or freed):
 * a running sync stops after its current batch with progress saved, file
 * changes queue up, and automatic syncs are skipped until resumed. Resume runs
 * a normal incremental sync, so finished files are not embedded again.
 */
let indexingPaused = false;
export function isIndexingPaused(): boolean {
  return indexingPaused;
}

export function setIndexingPaused(paused: boolean, root?: string): void {
  if (indexingPaused === paused) return;
  indexingPaused = paused;
  if (root) emitStatus(root);
}

// Progress reported to UI subscribers (e.g. settings panel).
export interface IndexStatus {
  indexing: boolean;
  /** Sync paused for this session; resumes with an incremental sync. */
  paused: boolean;
  done: number;
  total: number;
  files: number; // indexed files in store
  chunks: number;
  model: string; // active EmbedModel.id or remote model id
  /** "local" = onnxruntime-node; "remote" = provider /embeddings API. */
  backend: "local" | "remote";
  /** ONNX EP in use: dml | cuda | coreml | webgpu | cpu. Null until first load / remote. */
  device: string | null;
  /** GPU-class EP vs CPU (remote counts as neither — uses provider). */
  accelerator: "gpu" | "cpu" | "remote" | "pending";
  /** Human-readable device label for the UI. */
  deviceLabel: string;
  /** Local session state: unloaded while idle, loading, or ready. */
  embedder: "idle" | "loading" | "ready" | "remote";
  /** Selected embedding device id ("cpu", "dml:1", "cuda:0", "coreml"). */
  acceleratorId: string;
  /** Set when the selected GPU failed and embedding runs on CPU instead. */
  acceleratorError?: string;
  /** Active local model technical fields (undefined when remote). */
  modelRepo?: string;
  modelDtype?: string;
  modelPooling?: string;
  modelDim?: number;
  /** Remote endpoint host when using a provider embedding model. */
  remoteBaseUrl?: string;
  runtime: string;
  platform: string;
  vectorBytes: number;
  limitReason?: string;
}
let progress = { done: 0, total: 0 };
let indexLimitReason: string | undefined;
const statusSubs = new Set<(s: IndexStatus) => void>();
export function onIndexStatus(fn: (s: IndexStatus) => void): () => void {
  statusSubs.add(fn);
  return () => statusSubs.delete(fn);
}

/**
 * The model is loaded on first use and released after a minute idle, so "no
 * session" is the normal resting state, not a load in progress: report the
 * configured device then, and "loading" only while a session is starting.
 */
function embedderStateOf(device: string | null, backend: "local" | "remote"): IndexStatus["embedder"] {
  if (backend === "remote") return "remote";
  if (device) return "ready";
  return embedderLoading ? "loading" : "idle";
}

function deviceLabelOf(device: string | null, backend: "local" | "remote"): string {
  if (backend === "remote") return "Remote API";
  if (!device) {
    if (embedderLoading) return "Loading model…";
    const selected = parseAcceleratorId(acceleratorId).backend;
    const label = acceleratorError || selected === "cpu" ? deviceLabelOf("cpu", backend) : deviceLabelOf(selected, backend);
    return `${label} · idle, loads when needed`;
  }
  switch (device) {
    case "dml":
      return `GPU · ${acceleratorName} (DirectML)`;
    case "cuda":
      return `GPU · ${acceleratorName} (CUDA)`;
    case "coreml":
      return "GPU · CoreML";
    case "webgpu":
      return "GPU · WebGPU";
    case "cpu":
      return acceleratorError ? "CPU (selected GPU unavailable)" : "CPU";
    default:
      return device;
  }
}

function acceleratorOf(device: string | null, backend: "local" | "remote"): IndexStatus["accelerator"] {
  if (backend === "remote") return "remote";
  if (!device) {
    if (embedderLoading) return "pending";
    return acceleratorError || parseAcceleratorId(acceleratorId).backend === "cpu" ? "cpu" : "gpu";
  }
  return device === "cpu" ? "cpu" : "gpu";
}

export function getStatus(root: string): IndexStatus {
  const idx = memRoot === normRoot(root) ? memIndex : null;
  const backend: "local" | "remote" = remoteCfg ? "remote" : "local";
  const device = backend === "remote" ? null : embedDevice;
  return {
    indexing,
    paused: indexingPaused,
    done: progress.done,
    total: progress.total,
    files: idx ? Object.keys(idx.files).length : 0,
    chunks: idx ? idx.count : 0,
    model: getEmbedModelId(),
    backend,
    device,
    accelerator: acceleratorOf(device, backend),
    deviceLabel: deviceLabelOf(device, backend),
    embedder: embedderStateOf(device, backend),
    acceleratorId,
    acceleratorError: backend === "local" ? acceleratorError : undefined,
    modelRepo: backend === "local" ? activeModel.repo : undefined,
    modelDtype: backend === "local" ? activeModel.dtype : undefined,
    modelPooling: backend === "local" ? activeModel.pooling : undefined,
    modelDim: backend === "local" ? activeModel.dim : undefined,
    remoteBaseUrl: remoteCfg?.baseUrl,
    runtime: backend === "local" ? "onnxruntime-node + @huggingface/transformers" : "OpenAI-compatible /embeddings",
    platform: `${process.platform}-${process.arch}`,
    vectorBytes: idx?.vecs.byteLength ?? 0,
    limitReason: isLocalEmbeddingSuspended() ? EMBED_SUSPENDED_REASON : indexLimitReason,
  };
}

function emitStatus(root: string): void {
  if (statusTimer) {
    clearTimeout(statusTimer);
    statusTimer = null;
  }
  lastStatusAt = Date.now();
  if (!statusSubs.size) return;
  const s = getStatus(root);
  for (const fn of statusSubs) fn(s);
}

// Per-file progress used to fire a postMessage per file; coalesce it instead.
let statusTimer: ReturnType<typeof setTimeout> | null = null;
let lastStatusAt = 0;
function emitStatusThrottled(root: string): void {
  if (!statusSubs.size) return;
  if (statusTimer) return;
  const wait = Math.max(0, STATUS_THROTTLE_MS - (Date.now() - lastStatusAt));
  statusTimer = setTimeout(() => {
    statusTimer = null;
    emitStatus(root);
  }, wait);
}

/** Delete the persisted index for a workspace. */
export async function deleteIndex(root: string): Promise<void> {
  cancelDeferredSave();
  memIndex = emptyIndex();
  memRoot = normRoot(root);
  progress = { done: 0, total: 0 };
  try { await fs.unlink(metaPath(root)); } catch {}
  try { await fs.unlink(vecPath(root)); } catch {}
  emitStatus(root);
}

/** True when a workspace-relative path is real source (not vendor/build/junk). */
function isIndexableRel(rel: string): boolean {
  if (!rel || rel.startsWith("..")) return false;
  const parts = rel.split("/");
  const base = parts[parts.length - 1] || "";
  // Hidden files at any depth except common source dots (.env.example etc. skipped too).
  if (base.startsWith(".") && base !== ".gitignore" && base !== ".editorconfig") return false;
  for (const seg of parts) {
    if (!seg) continue;
    if (SKIP_DIR_SEGMENTS.has(seg)) return false;
    // Nested deps / generated trees often use these prefixes.
    if (seg.startsWith(".") && (seg === ".git" || seg.endsWith("_cache") || seg.endsWith("-cache"))) return false;
  }
  if (SKIP_BASENAMES.has(base)) return false;
  // Minified / bundled / source maps (not author source).
  if (/\.(min|bundle|chunk)\.(js|css|mjs|cjs)$/i.test(base)) return false;
  if (/\.map$/i.test(base)) return false;
  if (/\.(png|jpe?g|gif|webp|ico|svg|woff2?|ttf|eot|mp[34]|wav|zip|gz|tgz|7z|rar|pdf|wasm|exe|dll|so|dylib|bin|o|a|class|jar|war|ear|pyc|pyo|whl|lock)$/i.test(base)) {
    return false;
  }
  const ext = path.extname(base).toLowerCase();
  if (!EMBED_EXTS.has(ext)) return false;
  // package.json etc. OK; skip huge generated JSON dumps by name pattern.
  if (ext === ".json" && /(^|[-_.])(lock|bundle|manifest|sourcemap)([-_.]|$)/i.test(base)) return false;
  return true;
}

/**
 * Collects chunks from many files and embeds them in batched forward passes.
 * Batching is the difference between one ONNX call per chunk and one per ~24,
 * which dominates build cost.
 */
type PendingFile = { rel: string; hash: string; total: number; received: number; failed: boolean; chunks: { meta: Chunk; vec: number[] }[] };

class BatchEmbedder {
  private queue: { meta: Chunk; text: string; file: PendingFile }[] = [];
  private chars = 0;

  constructor(private readonly idx: IndexData) {}

  async addFile(rel: string, hash: string, pieces: ReturnType<typeof chunkFile>): Promise<void> {
    const file: PendingFile = { rel, hash, total: pieces.length, received: 0, failed: false, chunks: [] };
    if (!pieces.length) { dropPath(this.idx, rel); this.idx.files[rel] = hash; return; }
    // Unchanged chunks of an edited file keep their vectors; only new text is embedded.
    const reusable = new Map<string, number>();
    if (this.idx.files[rel] && this.idx.dim) {
      for (const r of pathRows(this.idx).get(rel) ?? []) {
        const m = this.idx.metas[r];
        if (m.hash) reusable.set(m.hash, r);
      }
    }
    const queued: { meta: Chunk; text: string }[] = [];
    for (const piece of pieces) {
      const meta: Chunk = { path: rel, start: piece.start, end: piece.end, hash: chunkHash(piece.text) };
      const row = reusable.get(meta.hash!);
      if (row === undefined) { queued.push({ meta, text: piece.text }); continue; }
      const dim = this.idx.dim;
      file.chunks.push({ meta, vec: Array.from(this.idx.vecs.subarray(row * dim, (row + 1) * dim)) });
      file.received++;
    }
    if (!queued.length) { this.complete(file); return; }
    for (const item of queued) {
      this.queue.push({ ...item, file });
      this.chars += item.text.length;
      if (this.queue.length >= EMBED_BATCH_TEXTS || this.chars >= EMBED_BATCH_CHARS) await this.flush();
    }
  }

  async flush(): Promise<void> {
    if (!this.queue.length) return;
    await waitForUserQuiet();
    const batch = this.queue;
    this.queue = [];
    this.chars = 0;
    const sameConfig = this.idx.fingerprint === getEmbedFingerprint();
    const vecs = sameConfig && indexingEnabled ? await embed(batch.map((b) => b.text)).catch(() => null) : null;
    const dim = this.idx.dim || vecs?.[0]?.length || 0;
    const valid = !!vecs && vecs.length === batch.length && dim > 0 && this.idx.fingerprint === getEmbedFingerprint()
      && vecs.every((v) => Array.isArray(v) && v.length === dim && v.every(Number.isFinite));
    for (let i = 0; i < batch.length; i++) {
      const { file, meta } = batch[i];
      file.received++;
      if (!valid) file.failed = true;
      else file.chunks.push({ meta, vec: vecs![i] });
      if (file.received === file.total && !file.failed) this.complete(file);
    }
  }

  private complete(file: PendingFile): void {
    const dim = this.idx.dim || file.chunks[0]?.vec.length || 0;
    const previousRows = this.idx.files[file.rel] ? (pathRows(this.idx).get(file.rel)?.length ?? 0) : 0;
    const nextRows = this.idx.count - previousRows + file.chunks.length;
    if (nextRows > MAX_INDEX_CHUNKS || nextRows * dim * 4 > MAX_VECTOR_BYTES) {
      indexLimitReason = "Semantic index memory limit reached; remaining files are available through text search.";
      return;
    }
    // A file's old vectors and hash stay valid until every replacement chunk succeeds.
    dropPath(this.idx, file.rel);
    file.chunks.sort((a, b) => a.meta.start - b.meta.start);
    for (const chunk of file.chunks) pushChunk(this.idx, chunk.meta, chunk.vec);
    this.idx.files[file.rel] = file.hash;
  }
}

async function embedFileInto(embedder: BatchEmbedder, idx: IndexData, root: string, rel: string): Promise<boolean> {
  if (!isIndexableRel(rel) || await isPathExcluded(root, rel)) {
    const removed = !!idx.files[rel];
    dropPath(idx, rel);
    delete idx.files[rel];
    return removed;
  }
  if (idx.fingerprint !== getEmbedFingerprint()) return false;
  const abs = path.join(root, rel);
  let st;
  try { st = await fs.stat(abs); } catch { return false; }
  if (st.size > MAX_FILE_BYTES) return false;
  let text: string;
  try { text = await fs.readFile(abs, "utf8"); } catch { return false; }
  const after = await fs.stat(abs).catch(() => null);
  if (!after || after.mtimeMs !== st.mtimeMs || after.size !== st.size) return false;
  const digest = contentDigest(text);
  const version = `${Math.round(st.mtimeMs)}:${st.size}:${digest}`;
  const previous = idx.files[rel];
  if (previous === version) return false;
  // Same bytes, new mtime: the vectors and line ranges are still exact.
  if (previous?.endsWith(`:${digest}`) && /^\d+(?:\.\d+)?:\d+:[a-f0-9]{64}$/.test(previous)) {
    idx.files[rel] = version;
    return true;
  }
  await embedder.addFile(rel, version, chunkFile(text));
  return true;
}

function contentDigest(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function sameFileMetadata(version: string | undefined, mtimeMs: number, size: number): boolean {
  // Old snapshots without a content hash must be rebuilt before serving hits.
  return !!version && /^\d+(?:\.\d+)?:\d+:[a-f0-9]{64}$/.test(version)
    && (version.startsWith(`${Math.round(mtimeMs)}:${size}:`) || version.startsWith(`${mtimeMs}:${size}:`));
}

/** Pending single-file updates while a full build runs (or coalesced watcher queue). */
const pendingUpserts = new Map<string, Set<string>>(); // rootKey -> rel paths
const pendingDeletes = new Map<string, Set<string>>();
let drainRunning = false;
/** Root key of the build or drain that currently owns the (single) busy state. */
let busyKey: string | null = null;
/** Builds asked to stop early because another folder became current. */
const cancelledBuilds = new Set<string>();
const rootByKey = new Map<string, string>();
let idleWaiters: Array<() => void> = [];

function queueKey(root: string): string {
  const key = normRoot(root);
  rootByKey.set(key, root);
  return key;
}

function waitIdle(): Promise<void> {
  return new Promise<void>((resolve) => { idleWaiters.push(resolve); });
}

function notifyIdle(): void {
  const waiters = idleWaiters;
  idleWaiters = [];
  for (const w of waiters) w();
}

/** Re-drain every root that has queued changes (a drain only ever serves one root at a time). */
function drainAll(): void {
  for (const key of new Set([...pendingUpserts.keys(), ...pendingDeletes.keys()])) {
    if (!(pendingUpserts.get(key)?.size || pendingDeletes.get(key)?.size)) continue;
    const root = rootByKey.get(key);
    if (root) void drainPending(root).catch(error => console.error("[semanticIndex] queued update failed:", error));
  }
}

/** A watcher burst shares embedding batches and persists one snapshot. */
export async function applyFileChanges(root: string, changes: ReadonlyMap<string, "up" | "del">): Promise<void> {
  if (!storageDir || !indexingEnabled || !root) return;
  const key = queueKey(root);
  if (!pendingUpserts.has(key)) pendingUpserts.set(key, new Set());
  if (!pendingDeletes.has(key)) pendingDeletes.set(key, new Set());
  const upserts = pendingUpserts.get(key)!, deletes = pendingDeletes.get(key)!;
  for (const [absOrRel, action] of changes) {
    const abs = path.isAbsolute(absOrRel) ? absOrRel : path.join(root, absOrRel);
    const rel = path.relative(root, abs).split(path.sep).join("/");
    if (!rel || rel.startsWith("..") || !isIndexableRel(rel)) continue;
    if (action === "del") { deletes.add(rel); upserts.delete(rel); }
    else { upserts.add(rel); deletes.delete(rel); }
  }
  await drainPending(root);
}

/** Index/update one file immediately (or queue if full build busy). */
export async function upsertFile(root: string, absOrRel: string): Promise<void> {
  if (!storageDir || !indexingEnabled || !root) return;
  const abs = path.isAbsolute(absOrRel) ? absOrRel : path.join(root, absOrRel);
  const rel = path.relative(root, abs).split(path.sep).join("/");
  if (!rel || rel.startsWith("..") || !isIndexableRel(rel)) return;
  if (await isPathExcluded(root, rel)) { await removeFile(root, rel); return; }
  const key = queueKey(root);
  if (indexing || drainRunning || indexingPaused) {
    if (!pendingUpserts.has(key)) pendingUpserts.set(key, new Set());
    pendingUpserts.get(key)!.add(rel);
    pendingDeletes.get(key)?.delete(rel);
    return;
  }
  const idx = await load(root);
  let st;
  try { st = await fs.stat(abs); } catch {
    await removeFile(root, abs);
    return;
  }
  if (sameFileMetadata(idx.files[rel], st.mtimeMs, st.size)) {
    const raw = await fs.readFile(abs, "utf8").catch(() => null);
    if (raw !== null && idx.files[rel].endsWith(`:${contentDigest(raw)}`)) return;
  }
  const embedder = new BatchEmbedder(idx);
  const changed = await embedFileInto(embedder, idx, root, rel);
  await embedder.flush();
  if (changed) await persist(root, idx);
  emitStatus(root);
}

/** Remove a file from the index (delete/rename). */
export async function removeFile(root: string, absOrRel: string): Promise<void> {
  if (!storageDir || !indexingEnabled || !root) return;
  const abs = path.isAbsolute(absOrRel) ? absOrRel : path.join(root, absOrRel);
  const rel = path.relative(root, abs).split(path.sep).join("/");
  if (!rel || rel.startsWith("..")) return;
  const key = queueKey(root);
  if (indexing || drainRunning) {
    if (!pendingDeletes.has(key)) pendingDeletes.set(key, new Set());
    pendingDeletes.get(key)!.add(rel);
    pendingUpserts.get(key)?.delete(rel);
    return;
  }
  const idx = await load(root);
  if (!idx.files[rel] && !pathRows(idx).has(rel)) return;
  dropPath(idx, rel);
  delete idx.files[rel];
  await persist(root, idx);
  emitStatus(root);
}

async function drainPending(root: string): Promise<void> {
  if (drainRunning || indexing || !indexingEnabled || indexingPaused || isLocalEmbeddingSuspended()) return;
  const key = queueKey(root);
  const ups = pendingUpserts.get(key);
  const dels = pendingDeletes.get(key);
  if ((!ups || !ups.size) && (!dels || !dels.size)) return;
  drainRunning = true;
  busyKey = key;
  indexLimitReason = undefined;
  try {
    const idx = await load(root);
    let changed = false;
    if (dels?.size) {
      const gone = new Set(dels);
      changed = [...gone].some(rel => !!idx.files[rel]);
      retainChunks(idx, (p) => !gone.has(p));
      for (const rel of gone) delete idx.files[rel];
      dels.clear();
    }
    if (ups?.size) {
      const list = [...ups];
      ups.clear();
      progress = { done: 0, total: list.length };
      indexing = true;
      emitStatus(root);
      const embedder = new BatchEmbedder(idx);
      let done = 0;
      for (const rel of list) {
        if (!indexingEnabled || indexingPaused || idx.fingerprint !== getEmbedFingerprint()) break;
        changed = await embedFileInto(embedder, idx, root, rel) || changed;
        if (indexLimitReason) break;
        done++;
        progress = { done, total: list.length };
        emitStatusThrottled(root);
      }
      await embedder.flush();
      // Paused: keep the files not reached yet queued for the resume.
      if (indexingPaused) for (const rel of list.slice(done)) if (!pendingDeletes.get(key)?.has(rel)) ups.add(rel);
      indexing = false;
    }
    if (changed && indexingEnabled) await persist(root, idx);
    emitStatus(root);
  } finally {
    drainRunning = false;
    indexing = false;
    busyKey = null;
    // More events may have arrived, for this root or one that waited behind it.
    drainAll();
    notifyIdle();
  }
}

/** (Re)build the index incrementally. Only re-embeds changed files. No-op if disabled/busy. */
export async function buildIndex(root: string, onProgress?: (done: number, total: number) => void): Promise<void> {
  if (!storageDir || !root || !indexingEnabled || indexingPaused) return;
  // Nothing can be embedded: leave the stored index as it is instead of marking every file as failed.
  if (isLocalEmbeddingSuspended()) { emitStatus(root); return; }
  const key = queueKey(root);
  // A build for the same folder is already running: nothing to add. A build or drain of
  // another folder is asked to stop (progress is saved) and this one starts when it ends.
  while (indexing || drainRunning) {
    if (indexing && busyKey === key) return;
    if (busyKey) cancelledBuilds.add(busyKey);
    await waitIdle();
    if (!indexingEnabled || indexingPaused) return;
  }
  cancelledBuilds.delete(key);
  indexing = true;
  busyKey = key;
  progress = { done: 0, total: 0 };
  indexLimitReason = undefined;
  emitStatus(root);
  try {
    const idx = await load(root);
    // Parallel scan + mtime/size in one pass (replaces serial walk + per-file stat).
    const { files: scanned, truncated } = await scanFiles(root, {
      maxFiles: 100_000,
      timeMs: 60_000,
      useGitignore: true,
    });
    if (cancelledBuilds.has(key)) return;
    const targets: string[] = [];
    const seen = new Set<string>();
    let removedFiles = false;
    for (const f of scanned) {
      const rel = f.rel;
      if (!isIndexableRel(rel)) continue;
      if (f.size > MAX_FILE_BYTES) continue;
      seen.add(rel);
      const prev = idx.files[rel];
      if (!sameFileMetadata(prev, f.mtimeMs, f.size)) targets.push(rel);
    }
    // A bounded/partial scan cannot prove that an unseen file was deleted.
    if (!truncated) {
      retainChunks(idx, (p) => seen.has(p));
      for (const rel of Object.keys(idx.files)) if (!seen.has(rel)) { delete idx.files[rel]; removedFiles = true; }
    }

    // Nothing to do — still save cleaned deletions if any, emit status.
    if (!targets.length) {
      if (removedFiles) await save(root, idx);
      return;
    }

    let done = 0;
    progress = { done: 0, total: targets.length };
    emitStatus(root);
    const embedder = new BatchEmbedder(idx);
    let lastSave = Date.now();
    let lastYield = Date.now();
    for (const rel of targets) {
      if (!indexingEnabled || indexingPaused || cancelledBuilds.has(key) || idx.fingerprint !== getEmbedFingerprint()) break;
      await embedFileInto(embedder, idx, root, rel);
      if (indexLimitReason) break;
      done++;
      progress = { done, total: targets.length };
      onProgress?.(done, targets.length);
      emitStatusThrottled(root);
      // Persist periodically so reopen mid-index keeps progress, but time-based
      // rather than every 25 files — the whole matrix is rewritten each save.
      if (Date.now() - lastSave > SAVE_THROTTLE_MS) {
        await embedder.flush();
        await save(root, idx);
        lastSave = Date.now();
      }
      if (Date.now() - lastYield > YIELD_EVERY_MS) {
        await new Promise<void>((r) => setImmediate(r));
        lastYield = Date.now();
      }
    }
    await embedder.flush();
    if (indexingEnabled) await save(root, idx);
  } finally {
    indexing = false;
    busyKey = null;
    cancelledBuilds.delete(key);
    emitStatus(root);
    drainAll();
    notifyIdle();
  }
}

/** Read the line range for each hit straight from disk (chunk text isn't cached). */
async function hydrate(
  root: string,
  hits: { meta: Chunk; score: number; version: string }[]
): Promise<{ path: string; start: number; end: number; text: string; score: number }[]> {
  const byFile = new Map<string, string[] | null>();
  const out: { path: string; start: number; end: number; text: string; score: number }[] = [];
  for (const h of hits) {
    if (!byFile.has(h.meta.path)) {
      try {
        if (await isPathExcluded(root, h.meta.path)) { byFile.set(h.meta.path, null); continue; }
        const raw = await fs.readFile(path.join(root, h.meta.path), "utf8");
        // A score and its locations describe one exact indexed file version.
        // Changed files are handled by current-text search until re-indexed.
        if (!h.version?.endsWith(`:${contentDigest(raw)}`)) { byFile.set(h.meta.path, null); continue; }
        byFile.set(h.meta.path, raw.split("\n"));
      } catch {
        byFile.set(h.meta.path, null);
      }
    }
    const lines = byFile.get(h.meta.path);
    if (!lines) continue; // file vanished since indexing
    const text = lines.slice(h.meta.start - 1, h.meta.end).join("\n").trim();
    out.push({
      path: h.meta.path,
      start: h.meta.start,
      end: h.meta.end,
      text: text.length > SNIPPET_MAX_CHARS ? text.slice(0, SNIPPET_MAX_CHARS) : text,
      score: h.score,
    });
  }
  return out;
}

/** Cosine top-k. Returns [] if index empty / embedder unavailable. */
export async function search(
  root: string,
  query: string,
  k = 12,
  filter?: (rel: string) => boolean
): Promise<{ path: string; start: number; end: number; text: string; score: number }[]> {
  if (!indexingEnabled || !storageDir || !root) return [];
  const idx = await load(root);
  if (!idx.count || !idx.dim) return [];
  const fingerprint = getEmbedFingerprint();
  const qv = await embedQuery(query);
  if (!qv || fingerprint !== getEmbedFingerprint()) return [];
  if (!idx.count || !idx.dim || qv.length !== idx.dim) return [];
  const dim = idx.dim;
  const q = Float32Array.from(qv);
  const vecs = idx.vecs;
  // Bounded top-k instead of scoring every chunk into an array and sorting it.
  const top: { meta: Chunk; score: number; version: string }[] = [];
  let floor = -Infinity;
  for (let r = 0; r < idx.count; r++) {
    const meta = idx.metas[r];
    if (filter && !filter(meta.path)) continue;
    const base = r * dim;
    let dot = 0;
    for (let i = 0; i < dim; i++) dot += q[i] * vecs[base + i]; // both normalized → cosine
    if (top.length === k && dot <= floor) continue;
    let pos = top.length;
    while (pos > 0 && top[pos - 1].score < dot) pos--;
    top.splice(pos, 0, { meta, score: dot, version: idx.files[meta.path] });
    if (top.length > k) top.pop();
    if (top.length === k) floor = top[k - 1].score;
  }
  return hydrate(root, top);
}

/** Row bookkeeping, exposed so its invariants can be tested without an embedder. */
export const indexRowsForTest = {
  empty: (dim: number): unknown => ({ ...emptyIndex(), dim }),
  push: (idx: unknown, path: string, start: number, vec: number[]): void => pushChunk(idx as IndexData, { path, start, end: start + 1 }, vec),
  remove: (idx: unknown, path: string): void => removeRows(idx as IndexData, path),
  rows: (idx: unknown, path: string): number[] => [...(pathRows(idx as IndexData).get(path) ?? [])].sort((a, b) => a - b),
  snapshot: (idx: unknown): Array<{ path: string; start: number; vec: number[] }> => {
    const data = idx as IndexData;
    return Array.from({ length: data.count }, (_, r) => ({ path: data.metas[r].path, start: data.metas[r].start, vec: Array.from(data.vecs.subarray(r * data.dim, (r + 1) * data.dim)) }));
  },
};
