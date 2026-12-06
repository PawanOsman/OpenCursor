/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/*
 * "Test connection" for the MCP server dialog. Runs in the extension host / desktop main process:
 * validate -> connect (spawn / initialize) -> tools/list -> resources & prompts counts -> keep the connection
 * ready for per-tool test calls until it is closed, cancelled, idle for 10 minutes, or the panel is disposed.
 * The child process tree is always killed; log output, results and event rates are capped.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { McpConnection, formatMcpToolResult, type McpConnectionOptions, type McpHost, type McpServerConfig } from "./mcpClient";
import { classifyMcpFailure } from "./mcpFailure";
import { validateMcpServerConfig } from "./mcpValidate";
import type { McpFailure, McpTestEvent, McpTestSummary, McpTestToolInfo } from "./extensibilityContracts";

export const TEST_ID = /^[A-Za-z0-9_-]{8,64}$/;
export const TEST_LIMITS = {
  maxLive: 2,
  idleMs: 10 * 60 * 1000,
  optionalCallMs: 8000,
  callMs: 30_000,
  maxTools: 500,
  schemaBytes: 64 * 1024,
  outputBytes: 64 * 1024,
  argsBytes: 256 * 1024,
  logRingBytes: 256 * 1024,
  logEventBytes: 2 * 1024,
  /** Cumulative log bytes posted to the UI per test; the full ring buffer stays for "Copy log". */
  logUiBytes: 512 * 1024,
  logTailBytes: 8 * 1024,
  flushMs: 100,
  eventsPerFlush: 20,
} as const;

type Emit = (event: McpTestEvent) => void;
export interface McpTestEnvironment {
  host?: McpHost;
  /** Open folder (undefined without one). */
  workspaceRoot(): string | undefined;
  /** Fallback working directory for user-scope servers without a folder. */
  contentDir(): string;
  /** Override for tests. */
  createConnection?(config: McpServerConfig, cwd: string, options: McpConnectionOptions): McpConnection;
}

interface Session {
  id: string;
  conn?: McpConnection;
  cancelled: boolean;
  ready: boolean;
  calling: boolean;
  tools: McpTestToolInfo[];
  secrets: string[];
  queue: { stream: "stdout" | "stderr" | "info" | "http"; text: string; at: number }[];
  flushTimer?: NodeJS.Timeout;
  idleTimer?: NodeJS.Timeout;
  ring: string;
  posted: number;
  capped: boolean;
  dropped: number;
  abort: AbortController;
}

const SENSITIVE_HEADERS = /^(authorization|cookie|set-cookie|proxy-authorization|x-api-key)$/i;

export class McpTestRunner {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly emit: Emit, private readonly env: McpTestEnvironment) {}

  get liveCount(): number { return this.sessions.size; }

  async start(testId: unknown, rawConfig: unknown, options: { timeoutMs?: number; scope?: "user" | "project" } = {}): Promise<void> {
    if (typeof testId !== "string" || !TEST_ID.test(testId)) return;
    this.cancel(testId);
    const failWith = (failure: McpFailure, session?: Session) => {
      this.emit({ type: "mcpTestResult", testId, ok: false, failure, logTail: session ? session.ring.slice(-TEST_LIMITS.logTailBytes) : "" });
    };
    const validated = validateMcpServerConfig(rawConfig, { requireName: false });
    if (!validated.ok) {
      failWith({ kind: "invalid-config", title: "The server definition is not valid", hint: validated.errors.map((issue) => issue.message).join(" "), detail: validated.errors.map((issue) => `${issue.field}: ${issue.message}`).join("\n") });
      return;
    }
    if (this.sessions.size >= TEST_LIMITS.maxLive) {
      failWith({ kind: "unknown", title: "Too many tests running", hint: "Close another test dialog first." });
      return;
    }
    const config: McpServerConfig = { ...validated.config, name: validated.config.name || "test", enabled: true };
    const timeoutMs = Math.min(300_000, Math.max(1000, Math.round(options.timeoutMs ?? config.timeoutMs ?? 15_000)));
    const session: Session = { id: testId, cancelled: false, ready: false, calling: false, tools: [], queue: [], ring: "", posted: 0, capped: false, dropped: 0, abort: new AbortController(),
      secrets: [...Object.entries(config.env ?? {}).filter(([, value]) => value.length >= 4).map(([, value]) => value), ...Object.entries(config.headers ?? {}).flatMap(([name, value]) => {
        const bare = value.replace(/^(Bearer|Basic|Token)\s+/i, "");
        return value.length >= 4 ? (SENSITIVE_HEADERS.test(name) || bare !== value ? [value, bare] : [value]) : [];
      })] };
    this.sessions.set(testId, session);
    const started = Date.now();
    const log = (stream: "stdout" | "stderr" | "info" | "http", text: string) => this.log(session, stream, text);
    const root = this.env.workspaceRoot();
    const cwdBase = root ?? this.env.contentDir();
    try { fs.mkdirSync(cwdBase, { recursive: true }); } catch { /* the spawn reports a missing directory */ }
    const connectionOptions: McpConnectionOptions = {
      onLog: log, detached: true,
      onPhase: (phase) => { if (!session.cancelled) this.emit({ type: "mcpTestPhase", testId, phase: phase === "spawning" ? "spawning" : phase }); },
    };
    const conn = this.env.createConnection ? this.env.createConnection(config, cwdBase, connectionOptions) : new McpConnection(config, this.env.host, cwdBase, connectionOptions);
    session.conn = conn;
    try {
      await conn.connect(timeoutMs);
      if (session.cancelled) return;
      const capabilities = (conn.serverInfo.capabilities ?? {}) as Record<string, unknown>;
      session.tools = conn.tools.slice(0, TEST_LIMITS.maxTools).map((tool) => this.toolInfo(tool));
      const summary: McpTestSummary = { serverName: conn.serverInfo.serverName, serverVersion: conn.serverInfo.serverVersion, protocolVersion: conn.serverInfo.protocolVersion, tools: session.tools, elapsedMs: 0 };
      const optional = async <T,>(label: string, run: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> => {
        try { return await run(AbortSignal.timeout(TEST_LIMITS.optionalCallMs)); }
        catch (error) { log("info", `${label} failed (ignored): ${error instanceof Error ? error.message : String(error)}`); return undefined; }
      };
      if (capabilities.resources && !session.cancelled) {
        this.emit({ type: "mcpTestPhase", testId, phase: "resources" });
        summary.resourceCount = (await optional("resources/list", (signal) => conn.listResources(signal)))?.length;
        summary.resourceTemplateCount = (await optional("resources/templates/list", (signal) => conn.listResourceTemplates(signal)))?.length;
      }
      if (capabilities.prompts && !session.cancelled) {
        this.emit({ type: "mcpTestPhase", testId, phase: "prompts" });
        summary.promptCount = (await optional("prompts/list", (signal) => conn.listPrompts(signal)))?.length;
      }
      if (session.cancelled) return;
      summary.elapsedMs = Date.now() - started;
      session.ready = true;
      this.touch(session);
      this.flush(session, true);
      this.emit({ type: "mcpTestPhase", testId, phase: "ready" });
      this.emit({ type: "mcpTestResult", testId, ok: true, summary });
    } catch (error) {
      if (session.cancelled) return;
      const failure = classifyMcpFailure(error, { ...conn.failureContext(timeoutMs), phase: undefined, cancelled: false });
      this.flush(session, true);
      const tail = session.ring.slice(-TEST_LIMITS.logTailBytes);
      this.teardown(session);
      failWith(failure, { ...session, ring: tail });
    }
  }

  async call(testId: unknown, callId: unknown, tool: unknown, args: unknown): Promise<void> {
    if (typeof testId !== "string" || typeof callId !== "string" || callId.length > 64) return;
    const reply = (ok: boolean, text: string, extra: { isError?: boolean; truncated?: boolean; elapsedMs?: number } = {}) =>
      this.emit({ type: "mcpTestCallResult", testId, callId, ok, text, isError: extra.isError, truncated: extra.truncated, elapsedMs: extra.elapsedMs ?? 0 });
    const session = this.sessions.get(testId);
    if (!session?.ready || !session.conn) { reply(false, "The test connection is not ready. Run the test again."); return; }
    if (typeof tool !== "string" || !session.tools.some((candidate) => candidate.name === tool)) { reply(false, `Unknown tool ${String(tool).slice(0, 80)}.`); return; }
    if (args === undefined || args === null) args = {};
    if (typeof args !== "object" || Array.isArray(args)) { reply(false, "Arguments must be a JSON object."); return; }
    let serialized = "";
    try { serialized = JSON.stringify(args); } catch { reply(false, "Arguments are not serializable."); return; }
    if (serialized.length > TEST_LIMITS.argsBytes) { reply(false, "Arguments are too large."); return; }
    const schema = session.tools.find((candidate) => candidate.name === tool)?.inputSchema as { required?: unknown } | undefined;
    const missing = Array.isArray(schema?.required) ? schema.required.filter((key): key is string => typeof key === "string" && !(key in (args as Record<string, unknown>))) : [];
    if (missing.length) { reply(false, `Missing required argument${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}.`); return; }
    if (session.calling) { reply(false, "Another tool call is still running."); return; }
    session.calling = true;
    this.touch(session);
    const started = Date.now();
    const timeout = AbortSignal.timeout(TEST_LIMITS.callMs);
    const signal = AbortSignal.any([timeout, session.abort.signal]);
    try {
      const result = await session.conn.callToolDetailed(tool, args, signal);
      let text = this.redact(session, formatMcpToolResult(result));
      const truncated = text.length > TEST_LIMITS.outputBytes;
      if (truncated) text = text.slice(0, TEST_LIMITS.outputBytes);
      reply(true, text, { isError: !!result.isError, truncated, elapsedMs: Date.now() - started });
    } catch (error) {
      const timedOut = timeout.aborted;
      reply(false, timedOut ? `The call timed out after ${TEST_LIMITS.callMs / 1000} s.` : this.redact(session, error instanceof Error ? error.message : String(error)), { elapsedMs: Date.now() - started });
    } finally {
      session.calling = false;
      this.touch(session);
    }
  }

  cancel(testId: unknown): void {
    if (typeof testId !== "string") return;
    const session = this.sessions.get(testId);
    if (!session) return;
    session.cancelled = true;
    this.teardown(session);
  }

  disposeAll(): void {
    for (const id of [...this.sessions.keys()]) this.cancel(id);
  }

  // --- internals -------------------------------------------------------------------------------------------------

  private toolInfo(tool: { name: string; description?: string; inputSchema?: object; annotations?: Record<string, unknown> }): McpTestToolInfo {
    let inputSchema: unknown = tool.inputSchema;
    try { if (inputSchema && JSON.stringify(inputSchema).length > TEST_LIMITS.schemaBytes) inputSchema = { note: "Schema omitted (larger than 64 KiB)." }; } catch { inputSchema = undefined; }
    return { name: tool.name, description: tool.description?.slice(0, 4000), inputSchema, annotations: tool.annotations };
  }

  private teardown(session: Session): void {
    if (session.flushTimer) clearTimeout(session.flushTimer);
    if (session.idleTimer) clearTimeout(session.idleTimer);
    session.flushTimer = undefined; session.idleTimer = undefined;
    session.abort.abort();
    session.ready = false;
    try { session.conn?.dispose(); } catch { /* already closed */ }
    session.conn = undefined;
    session.queue.length = 0;
    this.sessions.delete(session.id);
  }

  private touch(session: Session): void {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    session.idleTimer = setTimeout(() => { session.cancelled = true; this.teardown(session); }, TEST_LIMITS.idleMs);
    session.idleTimer.unref?.();
  }

  private redact(session: Session, text: string): string {
    let out = text;
    for (const secret of session.secrets) if (secret) out = out.split(secret).join("***");
    return out.replace(/(authorization|cookie|set-cookie|proxy-authorization)\s*[:=]\s*[^\r\n]+/gi, "$1: ***");
  }

  private log(session: Session, stream: "stdout" | "stderr" | "info" | "http", text: string): void {
    if (session.cancelled) return;
    const clean = this.redact(session, text);
    // Split into lines and cap each event.
    for (const line of clean.split(/\r?\n/)) {
      if (!line) continue;
      for (let i = 0; i < line.length; i += TEST_LIMITS.logEventBytes) {
        session.ring = (session.ring + `[${stream}] ${line.slice(i, i + TEST_LIMITS.logEventBytes)}\n`).slice(-TEST_LIMITS.logRingBytes);
        const last = session.queue[session.queue.length - 1];
        if (last && last.stream === stream && last.text.length + line.length < TEST_LIMITS.logEventBytes) last.text += `\n${line.slice(i, i + TEST_LIMITS.logEventBytes)}`;
        else session.queue.push({ stream, text: line.slice(i, i + TEST_LIMITS.logEventBytes), at: Date.now() });
      }
    }
    if (session.queue.length > 400) { session.dropped += session.queue.length - 400; session.queue.splice(0, session.queue.length - 400); }
    if (!session.flushTimer) {
      session.flushTimer = setTimeout(() => { session.flushTimer = undefined; this.flush(session); }, TEST_LIMITS.flushMs);
      session.flushTimer.unref?.();
    }
  }

  private flush(session: Session, all = false): void {
    if (session.cancelled) return;
    if (session.flushTimer) { clearTimeout(session.flushTimer); session.flushTimer = undefined; }
    const batch = session.queue.splice(0, all ? session.queue.length : TEST_LIMITS.eventsPerFlush);
    for (const entry of batch) {
      if (session.capped) break;
      if (session.posted + entry.text.length > TEST_LIMITS.logUiBytes) {
        session.capped = true;
        this.emit({ type: "mcpTestLog", testId: session.id, stream: "info", text: "... live log limit reached; further output is not shown (Copy log has the tail)", at: Date.now() });
        break;
      }
      session.posted += entry.text.length;
      this.emit({ type: "mcpTestLog", testId: session.id, stream: entry.stream, text: entry.text, at: entry.at });
    }
    if (session.capped) { session.queue.length = 0; session.dropped = 0; return; }
    if (session.queue.length || session.dropped) {
      if (session.dropped) { this.emit({ type: "mcpTestLog", testId: session.id, stream: "info", text: `... ${session.dropped} log lines dropped (output too fast)`, at: Date.now() }); session.dropped = 0; }
      if (session.queue.length) {
        session.flushTimer = setTimeout(() => { session.flushTimer = undefined; this.flush(session); }, TEST_LIMITS.flushMs);
        session.flushTimer.unref?.();
      }
    }
  }
}

/** Resolve the working directory a user typed (for display and tests). */
export const resolveMcpCwd = (base: string, cwd?: string) => (cwd ? path.resolve(base, cwd) : base);
