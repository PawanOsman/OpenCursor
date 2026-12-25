/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import * as http from "node:http";
import * as https from "node:https";
import type { McpServerConfig } from "./mcpClient";

export const CLAUDE_MEM_DOCS_URL = "https://github.com/thedotmack/claude-mem";
export const CLAUDE_MEM_DEFAULT_WORKER_URL = "http://127.0.0.1:37777";
export const CLAUDE_MEM_USER_AGENT = "claude-mem-opencursor/0.1.0";
export const CLAUDE_MEM_DEFAULT_TIMEOUT_MS = 5_000;
export const CLAUDE_MEM_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const CLAUDE_MEM_SEMANTIC_MIN_QUERY_LEN = 3;

/** Pinned local stdio MCP preset compatible with OpenCursor's McpServerConfig. */
export const CLAUDE_MEM_STDIO_MCP_CONFIG: McpServerConfig = {
  name: "claude-mem",
  transport: "stdio",
  command: "npx",
  args: ["-y", "claude-mem@17.18.1", "mcp"],
  enabled: true,
  description: "Claude-Mem persistent local SQLite/FTS5 memory MCP server",
};

/** Pinned hosted Streamable-HTTP MCP preset (OAuth 2.1 PKCE + RFC 7591 DCR; no static API key). */
export const CLAUDE_MEM_HTTP_MCP_CONFIG: McpServerConfig = {
  name: "claude-mem-hosted",
  transport: "http",
  url: "https://cmem.ai/api/mcp",
  enabled: true,
  description: "Claude-Mem hosted Streamable-HTTP MCP server",
};

export class ClaudeMemValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaudeMemValidationError";
  }
}

export interface ClaudeMemClientOptions {
  /** Base URL of the local Claude-Mem worker (defaults to http://127.0.0.1:37777). */
  workerUrl?: string;
  /** Optional local worker API token (sent as X-Claude-Mem-Token and Authorization: Bearer). */
  token?: string;
  /** Request timeout in milliseconds (defaults to 5000). */
  timeoutMs?: number;
  /** Maximum response payload in bytes (defaults to 2 MiB). */
  maxResponseBytes?: number;
  /** Allow non-loopback worker URLs when explicitly configured by the user (defaults to false). */
  allowRemote?: boolean;
}

export interface ClaudeMemRecord {
  id?: number | string;
  project?: string;
  title?: string;
  subtitle?: string;
  text?: string;
  type?: string;
  created_at?: string;
  [key: string]: unknown;
}

export interface ClaudeMemHealthResult {
  available: boolean;
  url: string;
  status?: number;
  data?: Record<string, unknown>;
  error?: string;
}

export interface ClaudeMemSearchInput {
  query: string;
  project: string;
  type?: string;
  limit?: number;
}

export interface ClaudeMemSearchResult {
  available: boolean;
  query: string;
  project: string;
  observations: ClaudeMemRecord[];
  sessions: ClaudeMemRecord[];
  prompts: ClaudeMemRecord[];
  totalResults: number;
  error?: string;
}

export interface ClaudeMemSemanticInput {
  query: string;
  project: string;
  limit?: number;
}

export interface ClaudeMemSemanticResult {
  available: boolean;
  skipped?: boolean;
  reason?: string;
  project: string;
  context: string;
  ids: number[];
  count: number;
  error?: string;
}

export interface ClaudeMemTimelineInput {
  project: string;
  anchor?: number;
  query?: string;
  depthBefore?: number;
  depthAfter?: number;
}

export interface ClaudeMemTimelineResult {
  available: boolean;
  project: string;
  text: string;
  ids: number[];
  error?: string;
}

export interface ClaudeMemObservationsInput {
  project: string;
  ids: number[];
  limit?: number;
}

export interface ClaudeMemObservationsResult {
  available: boolean;
  project: string;
  observations: ClaudeMemRecord[];
  error?: string;
}

export interface ClaudeMemRecallInput {
  query: string;
  project: string;
  type?: string;
  limit?: number;
  includeTimeline?: boolean;
  depthBefore?: number;
  depthAfter?: number;
}

export interface ClaudeMemRecallResult {
  available: boolean;
  project: string;
  query: string;
  usedSemanticFallback: boolean;
  observations: ClaudeMemRecord[];
  sessions: ClaudeMemRecord[];
  prompts: ClaudeMemRecord[];
  timelineText?: string;
  error?: string;
}

export interface ClaudeMemSaveInput {
  project: string;
  text: string;
  title?: string;
  metadata?: Record<string, unknown>;
  cwd?: string;
}

export interface ClaudeMemSaveResult {
  available: boolean;
  saved: boolean;
  skipped?: boolean;
  reason?: string;
  project: string;
  data?: Record<string, unknown>;
  error?: string;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "::ffff:127.0.0.1"]);
const BROWSER_HEADER_PREFIXES = ["origin", "referer", "sec-fetch-"];

const INNERMOST_PRIVATE_TAG = /<private(?:\s[^>]*)?>(?:(?!<private(?:\s[^>]*)?>)[\s\S])*?<\/private\s*>/gi;
const UNCLOSED_PRIVATE_TO_EOF = /<private(?:\s[^>]*)?>[\s\S]*$/gi;
const ORPHAN_CLOSE_PRIVATE_TAG = /<\/private\s*>/gi;

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
  /\bbearer\s+[A-Za-z0-9._~+/-]{6,}=*/gi,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAIza[A-Za-z0-9_-]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[bpas]-[A-Za-z0-9-]{10,}\b/gi,
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Validate a required project name, failing closed when missing, empty, or whitespace-only. */
export function requireClaudeMemProject(project: unknown): string {
  if (typeof project !== "string" || project.trim().length === 0) {
    throw new ClaudeMemValidationError("Claude-Mem requires a non-empty 'project' identifier.");
  }
  return project.trim();
}

/** Validate and normalize the Claude-Mem worker URL (loopback-only unless allowRemote is true). */
export function validateClaudeMemWorkerUrl(rawUrl?: string, allowRemote = false): URL {
  const input = (rawUrl ?? CLAUDE_MEM_DEFAULT_WORKER_URL).trim();
  if (!input) {
    throw new ClaudeMemValidationError("Claude-Mem worker URL must not be empty.");
  }
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new ClaudeMemValidationError(`Invalid Claude-Mem worker URL: "${input}".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ClaudeMemValidationError(`Unsupported Claude-Mem worker protocol: "${parsed.protocol}".`);
  }
  if (parsed.username || parsed.password) {
    throw new ClaudeMemValidationError("Claude-Mem worker URL must not contain embedded credentials.");
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!allowRemote && !LOOPBACK_HOSTS.has(host)) {
    throw new ClaudeMemValidationError(
      `Refusing non-loopback Claude-Mem worker host "${parsed.hostname}" without explicit allowRemote=true.`
    );
  }
  parsed.hash = "";
  parsed.search = "";
  if (parsed.pathname.endsWith("/")) {
    parsed.pathname = parsed.pathname.slice(0, -1) || "/";
  }
  return parsed;
}

/**
 * Strip nested and unclosed `<private>` tags case-insensitively until a fixed point.
 * Any unclosed `<private>` tag is redacted through EOF so reconstructed or truncated tags cannot leak.
 */
export function stripPrivateTags(input: string): string {
  let current = input;
  for (let i = 0; i < 1000; i++) {
    const prev = current;
    // First strip all closed innermost <private>...</private> pairs until no closed pair remains.
    for (let j = 0; j < 1000; j++) {
      const next = current.replace(INNERMOST_PRIVATE_TAG, "");
      if (next === current) break;
      current = next;
    }
    // Only after closed pairs are exhausted, redact any unclosed <private> tag through EOF.
    current = current
      .replace(UNCLOSED_PRIVATE_TO_EOF, "")
      .replace(ORPHAN_CLOSE_PRIVATE_TAG, "");
    if (current === prev) break;
  }
  return current;
}

/** Scrub case-insensitive Bearer tokens and common API key / private key patterns. */
export function scrubSecrets(input: string): string {
  let current = input;
  for (const pattern of SECRET_PATTERNS) {
    current = current.replace(pattern, "[REDACTED]");
  }
  return current;
}

/** Apply fixed-point `<private>` tag stripping followed by credential scrubbing. */
export function redactClaudeMemText(input: string): string {
  return scrubSecrets(stripPrivateTags(input));
}

/** Recursively redact strings, arrays, and object keys/values in metadata payloads. */
export function redactClaudeMemMetadata(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === "string") return redactClaudeMemText(value);
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => redactClaudeMemMetadata(item, seen));
  }
  const out: Record<string, unknown> = {};
  for (const [rawKey, rawVal] of Object.entries(value)) {
    const cleanKey = redactClaudeMemText(rawKey).trim();
    if (!cleanKey) continue;
    out[cleanKey] = redactClaudeMemMetadata(rawVal, seen);
  }
  return out;
}

/** Parse unique positive integer `#<id>` observation references from context/timeline markdown text. */
export function parseObservationIdsFromText(text: string, limit?: number): number[] {
  const ids: number[] = [];
  const seen = new Set<number>();
  const matches = text.matchAll(/#(\d+)\b/g);
  for (const match of matches) {
    const id = Number(match[1]);
    if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (limit !== undefined && limit > 0 && ids.length >= limit) break;
  }
  return ids;
}

function filterByProject(items: unknown, project: string): ClaudeMemRecord[] {
  if (!Array.isArray(items)) return [];
  const out: ClaudeMemRecord[] = [];
  for (const item of items) {
    if (!isRecord(item)) continue;
    if (item.project !== undefined && item.project !== project) continue;
    out.push(item as ClaudeMemRecord);
  }
  return out;
}

function clampPositiveInt(value: unknown, fallback: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const rounded = Math.trunc(value);
  if (rounded <= 0) return fallback;
  return Math.min(rounded, max);
}

interface HttpJsonResponse {
  ok: boolean;
  status: number;
  data?: unknown;
  error?: string;
}

function isBrowserHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return BROWSER_HEADER_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(prefix));
}

export class ClaudeMemClient {
  private readonly baseUrl: URL;
  private readonly token?: string;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(options: ClaudeMemClientOptions = {}) {
    this.baseUrl = validateClaudeMemWorkerUrl(options.workerUrl, options.allowRemote === true);
    const trimmedToken = typeof options.token === "string" ? options.token.trim() : "";
    this.token = trimmedToken || undefined;
    this.timeoutMs = clampPositiveInt(options.timeoutMs, CLAUDE_MEM_DEFAULT_TIMEOUT_MS, 60_000);
    this.maxResponseBytes = clampPositiveInt(options.maxResponseBytes, CLAUDE_MEM_MAX_RESPONSE_BYTES, 16 * 1024 * 1024);
  }

  get workerUrl(): string {
    return this.baseUrl.toString().replace(/\/$/, "");
  }

  private buildHeaders(hasJsonBody: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      "User-Agent": CLAUDE_MEM_USER_AGENT,
      Accept: "application/json",
    };
    if (hasJsonBody) {
      headers["Content-Type"] = "application/json";
    }
    if (this.token) {
      headers["X-Claude-Mem-Token"] = this.token;
      headers.Authorization = `Bearer ${this.token}`;
    }
    for (const key of Object.keys(headers)) {
      if (isBrowserHeader(key)) delete headers[key];
    }
    return headers;
  }

  private buildRouteUrl(routePath: string, params?: Record<string, string | number | undefined>): URL {
    const url = new URL(this.baseUrl.toString());
    const basePath = url.pathname === "/" ? "" : url.pathname;
    url.pathname = `${basePath}${routePath}`;
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined) continue;
        url.searchParams.set(key, String(value));
      }
    }
    return url;
  }

  private requestJson(
    method: "GET" | "POST",
    routePath: string,
    opts: { params?: Record<string, string | number | undefined>; body?: unknown; signal?: AbortSignal } = {}
  ): Promise<HttpJsonResponse> {
    if (opts.signal?.aborted) {
      return Promise.resolve({ ok: false, status: 0, error: "Request aborted" });
    }
    const url = this.buildRouteUrl(routePath, opts.params);
    const payload = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const headers = this.buildHeaders(payload !== undefined);
    if (payload !== undefined) {
      headers["Content-Length"] = String(Buffer.byteLength(payload, "utf8"));
    }

    const transport = url.protocol === "https:" ? https : http;
    return new Promise<HttpJsonResponse>((resolve) => {
      let settled = false;
      const finish = (result: HttpJsonResponse) => {
        if (settled) return;
        settled = true;
        opts.signal?.removeEventListener("abort", onAbort);
        resolve(result);
      };

      const req = transport.request(
        url,
        {
          method,
          headers,
          timeout: this.timeoutMs,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          // Refuse redirects instead of following cross-origin or unexpected targets.
          if (status >= 300 && status < 400) {
            res.resume();
            finish({ ok: false, status, error: `Refused HTTP redirect (${status})` });
            return;
          }

          const chunks: Buffer[] = [];
          let totalBytes = 0;
          res.on("data", (chunk: Buffer | string) => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buf.byteLength;
            if (totalBytes > this.maxResponseBytes) {
              res.destroy();
              finish({ ok: false, status, error: `Response exceeded ${this.maxResponseBytes} byte limit` });
              return;
            }
            chunks.push(buf);
          });
          res.on("end", () => {
            const rawText = Buffer.concat(chunks).toString("utf8");
            if (status < 200 || status >= 300) {
              finish({ ok: false, status, error: `HTTP ${status}${rawText ? `: ${rawText.slice(0, 200)}` : ""}` });
              return;
            }
            if (!rawText.trim()) {
              finish({ ok: true, status, data: {} });
              return;
            }
            try {
              const parsed: unknown = JSON.parse(rawText);
              finish({ ok: true, status, data: parsed });
            } catch {
              finish({ ok: false, status, error: "Invalid JSON response from Claude-Mem worker" });
            }
          });
          res.on("error", (err) => {
            finish({ ok: false, status, error: err.message });
          });
        }
      );

      const onAbort = () => {
        req.destroy();
        finish({ ok: false, status: 0, error: "Request aborted" });
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });

      req.on("timeout", () => {
        req.destroy();
        finish({ ok: false, status: 0, error: `Request timed out after ${this.timeoutMs}ms` });
      });
      req.on("error", (err) => {
        finish({ ok: false, status: 0, error: err.message });
      });

      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }

  /** Probe worker liveness via GET /api/health without crashing when offline. */
  async health(signal?: AbortSignal): Promise<ClaudeMemHealthResult> {
    const res = await this.requestJson("GET", "/api/health", { signal });
    if (!res.ok) {
      return { available: false, url: this.workerUrl, status: res.status || undefined, error: res.error };
    }
    return {
      available: true,
      url: this.workerUrl,
      status: res.status,
      data: isRecord(res.data) ? res.data : undefined,
    };
  }

  /** Step 1: Index discovery via GET /api/search?format=json with strict project isolation. */
  async search(input: ClaudeMemSearchInput, signal?: AbortSignal): Promise<ClaudeMemSearchResult> {
    const project = requireClaudeMemProject(input?.project);
    const query = typeof input?.query === "string" ? input.query.trim() : "";
    const limit = clampPositiveInt(input?.limit, 10, 100);
    const type = typeof input?.type === "string" && input.type.trim() ? input.type.trim() : undefined;

    const res = await this.requestJson("GET", "/api/search", {
      params: { query, project, type, limit, format: "json" },
      signal,
    });
    if (!res.ok || !isRecord(res.data)) {
      return {
        available: false,
        query,
        project,
        observations: [],
        sessions: [],
        prompts: [],
        totalResults: 0,
        error: res.error ?? "Invalid search response",
      };
    }

    const observations = filterByProject(res.data.observations, project);
    const sessions = filterByProject(res.data.sessions, project);
    const prompts = filterByProject(res.data.prompts, project);
    return {
      available: true,
      query: typeof res.data.query === "string" ? res.data.query : query,
      project,
      observations,
      sessions,
      prompts,
      totalResults: observations.length + sessions.length + prompts.length,
    };
  }

  /** Step 1b: Semantic fallback via POST /api/context/semantic (only invoked when trimmed query length >= 3). */
  async semanticSearch(input: ClaudeMemSemanticInput, signal?: AbortSignal): Promise<ClaudeMemSemanticResult> {
    const project = requireClaudeMemProject(input?.project);
    const query = typeof input?.query === "string" ? input.query.trim() : "";
    const limit = clampPositiveInt(input?.limit, 10, 100);
    if (query.length < CLAUDE_MEM_SEMANTIC_MIN_QUERY_LEN) {
      return {
        available: true,
        skipped: true,
        reason: "query_too_short",
        project,
        context: "",
        ids: [],
        count: 0,
      };
    }

    const res = await this.requestJson("POST", "/api/context/semantic", {
      body: { q: query, project, limit, format: "index" },
      signal,
    });
    if (!res.ok || !isRecord(res.data)) {
      return {
        available: false,
        project,
        context: "",
        ids: [],
        count: 0,
        error: res.error ?? "Invalid semantic search response",
      };
    }

    const context = typeof res.data.context === "string" ? res.data.context : "";
    const ids = parseObservationIdsFromText(context, limit);
    const count = typeof res.data.count === "number" && Number.isFinite(res.data.count) ? res.data.count : ids.length;
    return {
      available: true,
      project,
      context,
      ids,
      count,
    };
  }

  /** Step 2: Chronological context via GET /api/timeline (`anchor` XOR `query`, fail-closed). */
  async timeline(input: ClaudeMemTimelineInput, signal?: AbortSignal): Promise<ClaudeMemTimelineResult> {
    const project = requireClaudeMemProject(input?.project);
    const hasAnchor = input?.anchor !== undefined && input.anchor !== null;
    const query = typeof input?.query === "string" ? input.query.trim() : "";
    const hasQuery = query.length > 0;

    if (hasAnchor === hasQuery) {
      throw new ClaudeMemValidationError("Claude-Mem timeline requires exactly one of 'anchor' or 'query' (mutually exclusive).");
    }
    let anchor: number | undefined;
    if (hasAnchor) {
      if (typeof input.anchor !== "number" || !Number.isInteger(input.anchor) || input.anchor <= 0) {
        throw new ClaudeMemValidationError("Claude-Mem timeline 'anchor' must be a positive integer.");
      }
      anchor = input.anchor;
    }

    const depthBefore = clampPositiveInt(input?.depthBefore, 5, 50);
    const depthAfter = clampPositiveInt(input?.depthAfter, 5, 50);
    const res = await this.requestJson("GET", "/api/timeline", {
      params: {
        anchor,
        query: hasQuery ? query : undefined,
        depth_before: depthBefore,
        depth_after: depthAfter,
        project,
      },
      signal,
    });
    if (!res.ok || !isRecord(res.data)) {
      return { available: false, project, text: "", ids: [], error: res.error ?? "Invalid timeline response" };
    }

    const content = Array.isArray(res.data.content) ? res.data.content : [];
    const textParts: string[] = [];
    for (const block of content) {
      if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
        textParts.push(block.text);
      }
    }
    const text = textParts.join("\n");
    return {
      available: true,
      project,
      text,
      ids: parseObservationIdsFromText(text),
    };
  }

  /** Step 3: Batch observation hydration via POST /api/observations/batch (always passes countAccess: false). */
  async getObservationsBatch(input: ClaudeMemObservationsInput, signal?: AbortSignal): Promise<ClaudeMemObservationsResult> {
    const project = requireClaudeMemProject(input?.project);
    if (!Array.isArray(input?.ids)) {
      throw new ClaudeMemValidationError("Claude-Mem observations batch requires an 'ids' array.");
    }
    const ids = input.ids.filter((id): id is number => typeof id === "number" && Number.isInteger(id) && id > 0);
    if (ids.length === 0) {
      return { available: true, project, observations: [] };
    }
    const limit = clampPositiveInt(input?.limit, ids.length, 100);

    const res = await this.requestJson("POST", "/api/observations/batch", {
      body: { ids, project, countAccess: false, limit },
      signal,
    });
    if (!res.ok) {
      return { available: false, project, observations: [], error: res.error ?? "Invalid observations response" };
    }

    const rawItems = Array.isArray(res.data)
      ? res.data
      : isRecord(res.data) && Array.isArray(res.data.observations)
        ? res.data.observations
        : [];
    return {
      available: true,
      project,
      observations: filterByProject(rawItems, project),
    };
  }

  /** Full 3-step progressive disclosure workflow: search -> semantic fallback (if needed) -> optional timeline -> batch hydrate. */
  async recall(input: ClaudeMemRecallInput, signal?: AbortSignal): Promise<ClaudeMemRecallResult> {
    const project = requireClaudeMemProject(input?.project);
    const query = typeof input?.query === "string" ? input.query.trim() : "";
    const limit = clampPositiveInt(input?.limit, 5, 50);

    const step1 = await this.search({ query, project, type: input?.type, limit }, signal);
    if (!step1.available) {
      return {
        available: false,
        project,
        query,
        usedSemanticFallback: false,
        observations: [],
        sessions: [],
        prompts: [],
        error: step1.error,
      };
    }

    let candidateIds = parseObservationIdsFromRecords(step1.observations, limit);
    let usedSemanticFallback = false;
    if (candidateIds.length === 0 && query.length >= CLAUDE_MEM_SEMANTIC_MIN_QUERY_LEN) {
      const semantic = await this.semanticSearch({ query, project, limit }, signal);
      if (semantic.available && !semantic.skipped) {
        usedSemanticFallback = true;
        candidateIds = semantic.ids.slice(0, limit);
      }
    }

    let timelineText: string | undefined;
    if (input?.includeTimeline) {
      const tlInput: ClaudeMemTimelineInput = candidateIds.length > 0
        ? { project, anchor: candidateIds[0], depthBefore: input.depthBefore, depthAfter: input.depthAfter }
        : { project, query: query || project, depthBefore: input.depthBefore, depthAfter: input.depthAfter };
      const tl = await this.timeline(tlInput, signal);
      if (tl.available && tl.text) {
        timelineText = tl.text;
      }
    }

    const batch = candidateIds.length > 0
      ? await this.getObservationsBatch({ project, ids: candidateIds, limit }, signal)
      : { available: true, project, observations: [] as ClaudeMemRecord[] };

    return {
      available: batch.available,
      project,
      query,
      usedSemanticFallback,
      observations: batch.observations.length > 0 ? batch.observations : step1.observations,
      sessions: step1.sessions,
      prompts: step1.prompts,
      timelineText,
      error: batch.error,
    };
  }

  /** Opt-in durable memory save via POST /api/memory/save with fail-closed project check and pre-save redaction. */
  async save(input: ClaudeMemSaveInput, signal?: AbortSignal): Promise<ClaudeMemSaveResult> {
    const project = requireClaudeMemProject(input?.project);
    if (typeof input?.text !== "string") {
      throw new ClaudeMemValidationError("Claude-Mem save requires a 'text' string.");
    }

    const redactedText = redactClaudeMemText(input.text).trim();
    if (!redactedText) {
      return {
        available: true,
        saved: false,
        skipped: true,
        reason: "empty_after_redaction",
        project,
      };
    }

    const redactedTitle = typeof input.title === "string" ? redactClaudeMemText(input.title).trim() : "";
    const redactedMeta = isRecord(input.metadata) ? redactClaudeMemMetadata(input.metadata) : undefined;
    const cwd = typeof input.cwd === "string" && input.cwd.trim() ? input.cwd.trim() : undefined;

    const body: Record<string, unknown> = {
      text: redactedText,
      project,
    };
    if (redactedTitle) body.title = redactedTitle;
    if (isRecord(redactedMeta) && Object.keys(redactedMeta).length > 0) body.metadata = redactedMeta;
    if (cwd) body.cwd = cwd;

    const res = await this.requestJson("POST", "/api/memory/save", { body, signal });
    if (!res.ok) {
      return {
        available: false,
        saved: false,
        project,
        error: res.error ?? "Failed to save Claude-Mem observation",
      };
    }
    return {
      available: true,
      saved: true,
      project,
      data: isRecord(res.data) ? res.data : undefined,
    };
  }
}

function parseObservationIdsFromRecords(records: ClaudeMemRecord[], limit: number): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  for (const record of records) {
    const numericId = typeof record.id === "number" ? record.id : typeof record.id === "string" ? Number(record.id) : NaN;
    if (!Number.isInteger(numericId) || numericId <= 0 || seen.has(numericId)) continue;
    seen.add(numericId);
    out.push(numericId);
    if (out.length >= limit) break;
  }
  return out;
}
