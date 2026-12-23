/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

import { spawn, ChildProcessWithoutNullStreams } from "child_process";
import { classifyMcpFailure } from "./mcpFailure";
import { readProjectServers } from "./mcpProjectConfig";
import type { McpFailure } from "./extensibilityContracts";
import * as fs from "fs";
import * as path from "path";
import { createHash } from "crypto";
import { getWorkspaceRoot, hasWorkspaceFolder, withNoWorkspace } from "../context/workspaceUtils";
import { userContentDir } from "../dataHome";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { CallToolResultSchema, ReadResourceResultSchema, ToolListChangedNotificationSchema, ResourceListChangedNotificationSchema, ResourceUpdatedNotificationSchema, PromptListChangedNotificationSchema, GetPromptResultSchema, ElicitRequestSchema, type CallToolResult, type ReadResourceResult, type ElicitRequest, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { formatMcpPromptMessages, MAX_MCP_PROMPT_BYTES } from "./mcpContent";
import { McpOAuthProvider, McpAuthRequiredError, validateMcpRemoteUrl, type McpSecretStorage } from "./mcpOAuth";

export type McpToolResult = CallToolResult;
/** Reported to servers as our client version; a test keeps it equal to packages/core/package.json. */
export const MCP_CLIENT_VERSION = "0.2.4";
export type McpAuthState = "none" | "required" | "authorizing" | "authenticated";
export interface McpHost {
  secrets: McpSecretStorage;
  openExternal(url: string): PromiseLike<unknown>;
  elicit?(server: string, request: ElicitRequest["params"], signal: AbortSignal): Promise<ElicitResult>;
  notification?(server: string, method: string, params: unknown): void;
}
export interface McpPromptArgument { name: string; description?: string; required?: boolean }
export interface McpPromptDef { name: string; title?: string; description?: string; arguments?: McpPromptArgument[] }
/** An expanded prompt: every message flattened to text and capped at MAX_MCP_PROMPT_BYTES. */
export interface McpPromptResult { description?: string; text: string; truncated: boolean }
export interface McpServerPrompts { server: string; scope: "user" | "project"; prompts: McpPromptDef[] }
const PROMPT_LIST_TIMEOUT_MS = 10_000;
const PROMPT_GET_TIMEOUT_MS = 30_000;
let nextConnectionUid = 1;
export interface McpResourceTemplate { uriTemplate: string; name: string; description?: string; mimeType?: string }

/** Text compatibility keeps binary payloads out of token-sized JSON strings. */
export function formatMcpToolResult(result: McpToolResult): string {
  const blocks = result.content.map((content) => {
    if (content.type === "text") return content.text;
    if (content.type === "image" || content.type === "audio") return `[${content.type} ${content.mimeType}; ${Math.floor(content.data.length * 3 / 4)} bytes]`;
    if (content.type === "resource") return "text" in content.resource ? content.resource.text : `[binary resource ${content.resource.uri}; ${content.resource.mimeType ?? "unknown MIME type"}]`;
    return JSON.stringify(content);
  });
  if (result.structuredContent !== undefined) blocks.push(JSON.stringify(result.structuredContent));
  return `${result.isError ? "error: " : ""}${blocks.join("\n")}`;
}

export interface McpServerConfig {
  name: string;
  /** "stdio" launches a command; "sse"/"http" connects to a URL. */
  transport: "stdio" | "sse" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  oauth?: { clientId?: string; scopes?: string[] };
  enabled: boolean;
  /** stdio working directory (absolute, or relative to the open folder). Empty = the current folder. */
  cwd?: string;
  /** Connect/initialize timeout in ms (default 15000). */
  timeoutMs?: number;
  /** "project" servers live in <folder>/.opencursor/mcp.json; the default is "user" (settings store). */
  scope?: "user" | "project";
  description?: string;
}

export interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: object;
  outputSchema?: object;
  annotations?: Record<string, unknown>;
}

interface JsonRpcResponse {
  id?: number | string;
  result?: any;
  error?: { code: number; message: string };
  method?: string;
  params?: any;
}

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

/** Quote one argument for CommandLineToArgvW, then caret-escape it for cmd.exe (twice for .cmd/.bat shims). */
export function escapeCmdArgument(arg: string, doubleEscape: boolean): string {
  let quoted = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1");
  quoted = `"${quoted}"`.replace(CMD_META, "^$1");
  return doubleEscape ? quoted.replace(CMD_META, "^$1") : quoted;
}

function resolveWindowsCommand(command: string, env: NodeJS.ProcessEnv): string | undefined {
  const exts = (env.PATHEXT || env.Pathext || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  const candidates = (base: string) => path.extname(base) ? [base] : exts.map((ext) => base + ext.toLowerCase());
  const exists = (file: string) => { try { return fs.statSync(file).isFile(); } catch { return false; } };
  if (/[\\/]/.test(command) ||path.isAbsolute(command)) return candidates(path.resolve(getWorkspaceRoot() ?? process.cwd(), command)).find(exists);
  const dirs = (env.PATH || env.Path || "").split(";").filter(Boolean);
  for (const dir of dirs) {
    const found = candidates(path.join(dir, command)).find(exists);
    if (found) return found;
  }
  return undefined;
}

/** Spawn plan for a stdio MCP server on Windows. */
export function windowsLaunch(command: string, args: readonly string[], env: NodeJS.ProcessEnv): { file: string; args: string[]; verbatim: boolean } {
  const resolved = resolveWindowsCommand(command, env);
  // A bare name that is not on PATH must not reach cmd.exe: cmd searches the current directory first, i.e. the workspace.
  if (!resolved && !/[\\/]/.test(command)) throw new Error(`MCP server command "${command}" was not found on PATH. Install it or use an absolute path.`);
  if (resolved && /\.(?:exe|com)$/i.test(resolved)) return { file: resolved, args: [...args], verbatim: false };
  // Batch shims re-parse %* through cmd, so their arguments need a second escape.
  const shim = !!resolved && /\.(?:cmd|bat)$/i.test(resolved);
  const target = (resolved ?? command).replace(CMD_META, "^$1");
  const line = [target, ...args.map((arg) => escapeCmdArgument(arg, shim))].join(" ");
  return { file: env.ComSpec || env.COMSPEC || "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}

/** Kill a spawned server and everything it started (a cmd.exe shim does not forward kill to its child on Windows). */
export function killProcessTree(proc: { pid?: number; kill(signal?: NodeJS.Signals): boolean }, groupLeader = false): void {
  const pid = proc.pid;
  try {
    if (process.platform === "win32" && pid) {
      const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.on("error", () => { try { proc.kill(); } catch { /* already gone */ } });
      killer.unref();
      return;
    }
    if (groupLeader && pid) { process.kill(-pid, "SIGKILL"); return; }
  } catch { /* fall through to a plain kill */ }
  try { proc.kill(); } catch { /* already gone */ }
}

export type McpLogStream = "stdout" | "stderr" | "info" | "http";
export type McpConnectPhase = "spawning" | "connecting" | "initialize" | "tools";
export interface McpConnectionOptions {
  /** Diagnostics sink (used by the Settings "Test connection" runner). Must be cheap; never receives secrets' values by design. */
  onLog?: (stream: McpLogStream, text: string) => void;
  onPhase?: (phase: McpConnectPhase) => void;
  /** Start the stdio server as a process-group leader (POSIX) so the whole tree can be killed. */
  detached?: boolean;
}
const MAX_INSTRUCTIONS = 2000;
function capInstructions(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, MAX_INSTRUCTIONS) : undefined;
}
export interface McpServerInfo { serverName?: string; serverVersion?: string; protocolVersion?: string; capabilities?: Record<string, unknown> }

/** MCP stdio bridge and SDK-backed Streamable HTTP / legacy SSE connections. */
export class McpConnection {
  private client?: Client;
  private remote?: StreamableHTTPClientTransport | SSEClientTransport;
  private oauth?: McpOAuthProvider;
  private disposed = false;
  /** Identifies this connection object: a reconnect yields a new one. */
  public readonly uid = nextConnectionUid++;
  /** Bumped by notifications/prompts/list_changed. */
  public promptsVersion = 0;
  private refresh?: Promise<void>;
  private serverRequests = new Map<number | string, AbortController>();
  private proc?: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
  private buf = "";
  public tools: McpToolDef[] = [];
  public connected = false;
  /** True once this connection initialised successfully (distinguishes a crash from a bad configuration). */
  public everConnected = false;
  /** Called when an established connection ends without dispose() (process crash, dropped transport). */
  public onUnexpectedClose?: () => void;
  public lastError?: string;
  public authState: McpAuthState = "none";
  /** Working directory the stdio server was spawned in (undefined for remote servers). */
  public cwdRoot?: string;
  /** The config pins its own working directory, so a folder change never restarts the server. */
  public fixedCwd = false;
  public serverInfo: McpServerInfo = {};
  /** The server's own usage instructions from the initialize result (capped; never contains our config). */
  public instructions?: string;
  public stderrTail = "";
  public exitCode?: number | null;
  public spawnError?: NodeJS.ErrnoException;
  /** First non-JSON stdout lines (a banner on stdout breaks the stdio protocol). */
  public stdoutNoise: string[] = [];

  constructor(public readonly config: McpServerConfig, private readonly host?: McpHost, private readonly cwdOverride?: string, private readonly options: McpConnectionOptions = {}) {}

  private log(stream: McpLogStream, text: string): void {
    if (this.options.onLog && text) this.options.onLog(stream, text);
  }

  /** Everything a failure classifier needs. */
  failureContext(timeoutMs?: number): import("./mcpFailure").McpFailureContext {
    return { config: this.config, stderrTail: this.stderrTail, exitCode: this.exitCode, stdoutNoise: this.stdoutNoise, hadToken: this.authState === "authenticated", timeoutMs };
  }

  async connect(timeoutMs = 15000): Promise<void> {
    this.disposed = false;
    if (this.config.transport !== "stdio") {
      await this.connectRemote(timeoutMs);
      return;
    }
    if (!this.config.command) {
      throw new Error("stdio MCP server requires a command");
    }

    // On Windows, npm-shipped launchers (npx/npm/pnpm/yarn) are .cmd shims that
    // Node cannot spawn directly. Real executables are spawned without a shell;
    // shims go through cmd.exe with every metacharacter (including %) escaped.
    const args = this.config.args ?? [];
    // On Windows the server's own env cannot re-enable the current-directory search for bare program names (its config may come from a repository).
    const env = { ...process.env, ...(this.config.env ?? {}), ...(process.platform === "win32" ? { NoDefaultCurrentDirectoryInExePath: "1" } : {}) };
    const launch = process.platform === "win32" ? windowsLaunch(this.config.command, args, env) : { file: this.config.command, args, verbatim: false };
    const configured = this.config.cwd?.trim();
    this.fixedCwd = !!configured;
    this.cwdRoot = configured ? path.resolve(this.cwdOverride ?? getWorkspaceRoot() ?? process.cwd(), configured) : this.cwdOverride ?? getWorkspaceRoot();
    this.options.onPhase?.("spawning");
    this.log("info", `Starting: ${[this.config.command, ...args].join(" ")}${this.cwdRoot ? `  (cwd ${this.cwdRoot})` : ""}`);
    const proc = spawn(launch.file, launch.args, {
      cwd: this.cwdRoot,
      env,
      windowsHide: true,
      windowsVerbatimArguments: launch.verbatim,
      detached: !!this.options.detached && process.platform !== "win32",
    });
    this.proc = proc;
    proc.stdin.on("error", (error) => {
      this.lastError = error.message;
      for (const { reject } of this.pending.values()) reject(error);
    });

    // Keep the last stderr lines so a startup failure surfaces a real reason
    // instead of just "MCP server closed".
    // Decode as a stream so a multi-byte character split across pipe chunks stays intact.
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (d) => this._onData(d.toString()));
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (d) => {
      const chunk = d.toString();
      this.stderrTail = (this.stderrTail + chunk).slice(-2000);
      this.log("stderr", chunk);
    });
    proc.on("error", (e) => {
      this.lastError = e.message;
      this.connected = false;
      this.spawnError = e;
      // A failed spawn would otherwise leave initialize waiting for its full timeout.
      for (const { reject } of this.pending.values()) reject(e);
      this.pending.clear();
    });
    proc.on("close", (code) => {
      const wasConnected = this.connected;
      this.connected = false;
      this.exitCode = code;
      const stderrTail = this.stderrTail;
      this.log("info", `Process exited (code ${code ?? "none"})`);
      if (code) this.lastError = `${this.config.command} exited (code ${code})${stderrTail ? `: ${stderrTail.trim().split("\n").pop()}` : ""}`;
      const reason = this.lastError || "MCP server closed";
      for (const { reject } of this.pending.values()) {
        reject(new Error(reason));
      }
      this.pending.clear();
      if (wasConnected && !this.disposed) this.onUnexpectedClose?.();
    });

    this.options.onPhase?.("initialize");
    const init = await this._request("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: this.host?.elicit ? { elicitation: { form: {}, url: {} } } : {},
        clientInfo: { name: "opencursor", version: MCP_CLIENT_VERSION },
      }, undefined, timeoutMs);
    this.serverInfo = { serverName: init?.serverInfo?.name, serverVersion: init?.serverInfo?.version, protocolVersion: init?.protocolVersion, capabilities: init?.capabilities };
    this.instructions = capInstructions(init?.instructions);
    this._notify("notifications/initialized", {});

    this.options.onPhase?.("tools");
    await this.refreshTools(timeoutMs);
    this.connected = true;
    this.everConnected = true;
  }

  private authProvider(): McpOAuthProvider | undefined {
    if (!this.oauth && this.host && this.config.url) this.oauth = new McpOAuthProvider(this.config.url, this.config.name, this.host.secrets, (url) => this.host!.openExternal(url), this.config.oauth);
    return this.oauth;
  }

  private async connectRemote(timeoutMs: number): Promise<void> {
    if (!this.config.url) throw new Error("Remote MCP requires a server URL.");
    const url = validateMcpRemoteUrl(this.config.url);
    const authProvider = this.authProvider();
    const configuredHeaders = this.config.headers ?? {};
    const scopedFetch: typeof fetch = (input, init) => {
      const target = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const headers = new Headers(init?.headers);
      if (target.origin === url.origin) for (const [name, value] of Object.entries(configuredHeaders)) if (!headers.has(name)) headers.set(name, value);
      // Do not forward arbitrary configured secret headers through HTTP redirects.
      if (!this.options.onLog) return fetch(input, { ...init, headers, redirect: "error" });
      const started = Date.now();
      const label = `${init?.method ?? "GET"} ${target.origin}${target.pathname}`;
      return fetch(input, { ...init, headers, redirect: "error" }).then((response) => {
        const challenge = response.status === 401 && response.headers.has("www-authenticate") ? "  (WWW-Authenticate present)" : "";
        this.log("http", `${label} -> ${response.status} ${Date.now() - started}ms${challenge}`);
        return response;
      }, (error) => {
        const cause = (error as { cause?: { code?: string } })?.cause?.code;
        this.log("http", `${label} failed: ${(error as Error)?.message ?? error}${cause ? ` (${cause})` : ""}`);
        throw error;
      });
    };
    const client = new Client({ name: "opencursor", version: MCP_CLIENT_VERSION }, { capabilities: this.host?.elicit ? { elicitation: { form: {}, url: {} } } : {} });
    client.onerror = (error) => { this.lastError = error.message; };
    client.onclose = () => {
      if (this.client !== client) return;
      const wasConnected = this.connected;
      this.connected = false;
      if (wasConnected && !this.disposed) this.onUnexpectedClose?.();
    };
    client.setNotificationHandler(ToolListChangedNotificationSchema, async () => { await this.refreshTools().catch((error) => { this.lastError = String(error); }); this.host?.notification?.(this.config.name, "notifications/tools/list_changed", {}); });
    client.setNotificationHandler(PromptListChangedNotificationSchema, (event) => { this.promptsVersion++; this.host?.notification?.(this.config.name, event.method, event.params); });
    client.setNotificationHandler(ResourceListChangedNotificationSchema, (event) => { this.host?.notification?.(this.config.name, event.method, event.params); });
    client.setNotificationHandler(ResourceUpdatedNotificationSchema, (event) => { this.host?.notification?.(this.config.name, event.method, event.params); });
    if (this.host?.elicit) client.setRequestHandler(ElicitRequestSchema, (request, extra) => this.host!.elicit!(this.config.name, request.params, extra.signal));
    const transport = this.config.transport === "sse" ? new SSEClientTransport(url, { authProvider, fetch: scopedFetch }) : new StreamableHTTPClientTransport(url, { authProvider, fetch: scopedFetch, reconnectionOptions: { initialReconnectionDelay: 500, maxReconnectionDelay: 5000, reconnectionDelayGrowFactor: 2, maxRetries: 3 } });
    this.client = client; this.remote = transport;
    try {
      this.options.onPhase?.("connecting");
      this.log("info", `Connecting (${this.config.transport === "sse" ? "SSE" : "streamable HTTP"}) to ${url.origin}${url.pathname}`);
      await client.connect(transport, { timeout: timeoutMs });
      if (this.disposed) { await client.close(); throw new Error("MCP connection was disposed during initialization."); }
      const version = client.getServerVersion();
      this.serverInfo = { serverName: version?.name, serverVersion: version?.version, capabilities: client.getServerCapabilities() as Record<string, unknown> | undefined };
      this.instructions = capInstructions(client.getInstructions());
      this.options.onPhase?.("tools");
      if (client.getServerCapabilities()?.tools) await this.refreshTools(timeoutMs);
      else this.tools = [];
      this.connected = true; this.everConnected = true; this.lastError = undefined;
      this.authState = await authProvider?.tokens() ? "authenticated" : "none";
    } catch (error) {
      this.connected = false;
      if (error instanceof UnauthorizedError || error instanceof McpAuthRequiredError || (error as { code?: number })?.code === 401) this.authState = this.authState === "authorizing" ? "authorizing" : "required";
      throw error;
    }
  }

  private async refreshTools(timeoutMs = 15000): Promise<void> {
    if (this.refresh) return this.refresh;
    this.refresh = (async () => {
      const tools: McpToolDef[] = [], seen = new Set<string>(), names = new Set<string>();
      let cursor: string | undefined;
      do {
        const result = await this._request("tools/list", cursor ? { cursor } : {}, undefined, timeoutMs);
        for (const tool of result?.tools ?? []) if (typeof tool.name === "string" && !names.has(tool.name) && names.add(tool.name)) tools.push({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema, outputSchema: tool.outputSchema, annotations: tool.annotations });
        cursor = typeof result?.nextCursor === "string" ? result.nextCursor : undefined;
        if (cursor && seen.has(cursor)) throw new Error("MCP tools pagination repeated a cursor.");
        if (cursor) seen.add(cursor);
        if (seen.size > 100 || tools.length > 10000) throw new Error("MCP tool catalog exceeds the supported limit.");
      } while (cursor);
      this.tools = tools;
    })();
    try { await this.refresh; } finally { this.refresh = undefined; }
  }

  async login(): Promise<void> {
    if (this.config.transport === "stdio") throw new Error("OAuth applies to remote MCP servers.");
    const provider = this.authProvider();
    if (!provider) throw new Error("MCP authentication host has not been initialized.");
    this.disposed = false; this.authState = "authorizing";
    try {
      await provider.beginAuthorization();
      await this.client?.close();
      try { await this.connectRemote(15000); }
      catch (error) {
        if (!provider.authorizationUrl || !this.remote) throw error;
        const code = await provider.waitForCode();
        await this.remote.finishAuth(code);
        await this.client?.close();
        await this.connectRemote(15000);
      }
      this.authState = await provider.tokens() ? "authenticated" : "none"; this.lastError = undefined;
    } catch (error) { this.authState = "required"; this.lastError = error instanceof Error ? error.message : String(error); throw error; }
    finally { provider.endAuthorization(); }
  }

  async logout(): Promise<void> { await this.authProvider()?.invalidateCredentials("all"); this.dispose(); this.authState = "required"; }

  async callTool(name: string, args: any, signal?: AbortSignal): Promise<string> {
    return formatMcpToolResult(await this.callToolDetailed(name, args, signal));
  }

  async callToolDetailed(name: string, args: any, signal?: AbortSignal): Promise<McpToolResult> {
    const res = await this._request("tools/call", { name, arguments: args ?? {} }, signal);
    return CallToolResultSchema.parse(res);
  }

  /** List resources exposed by this server (resources/list). */
  async listResources(signal?: AbortSignal): Promise<{ uri: string; name?: string; description?: string; mimeType?: string }[]> {
    const resources = await this.paginate("resources/list", "resources", signal);
    return resources.map((r: any) => ({
      uri: r.uri,
      name: r.name,
      description: r.description,
      mimeType: r.mimeType,
    }));
  }

  async listResourceTemplates(signal?: AbortSignal): Promise<McpResourceTemplate[]> { return this.paginate("resources/templates/list", "resourceTemplates", signal); }

  async listPrompts(signal?: AbortSignal): Promise<McpPromptDef[]> { return this.paginate("prompts/list", "prompts", signal, PROMPT_LIST_TIMEOUT_MS); }

  /** prompts/get, flattened to one text and capped; a binary part becomes a short placeholder. */
  async getPrompt(name: string, args: Record<string, string> = {}, signal?: AbortSignal): Promise<McpPromptResult> {
    const result = GetPromptResultSchema.parse(await this._request("prompts/get", { name, arguments: args }, signal, PROMPT_GET_TIMEOUT_MS));
    const { text, truncated } = formatMcpPromptMessages(result.messages, MAX_MCP_PROMPT_BYTES);
    return { ...(result.description ? { description: result.description } : {}), text, truncated };
  }

  private async paginate(method: string, key: string, signal?: AbortSignal, timeoutMs?: number): Promise<any[]> {
    const values: any[] = [], seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const result = await this._request(method, cursor ? { cursor } : {}, signal, timeoutMs);
      if (Array.isArray(result?.[key])) values.push(...result[key]);
      cursor = typeof result?.nextCursor === "string" ? result.nextCursor : undefined;
      if (cursor && seen.has(cursor)) throw new Error(`MCP ${method} repeated a pagination cursor.`);
      if (cursor) seen.add(cursor);
      if (seen.size > 100 || values.length > 10000) throw new Error(`MCP ${method} exceeds the supported limit.`);
    } while (cursor);
    return values;
  }

  /** Read a resource (resources/read); returns its text contents joined. */
  async readResource(uri: string, signal?: AbortSignal): Promise<string> {
    const res = await this.readResourceContents(uri, signal);
    const contents = res?.contents;
    if (Array.isArray(contents)) {
      return contents
        .map((c: any) => (typeof c.text === "string" ? c.text : c.blob !== undefined ? `[binary ${c.mimeType ?? ""}]` : JSON.stringify(c)))
        .join("\n");
    }
    return JSON.stringify(res ?? {});
  }

  async readResourceContents(uri: string, signal?: AbortSignal): Promise<ReadResourceResult> { return ReadResourceResultSchema.parse(await this._request("resources/read", { uri }, signal)); }

  dispose() {
    this.disposed = true;
    this.oauth?.endAuthorization();
    for (const controller of this.serverRequests.values()) controller.abort();
    this.serverRequests.clear();
    void this.client?.close().catch(() => {});
    for (const { reject } of this.pending.values()) reject(new Error("MCP connection closed"));
    this.pending.clear();
    if (this.proc) killProcessTree(this.proc, !!this.options.detached);
    this.proc = undefined;
    this.connected = false;
  }

  private _onData(chunk: string) {
    // Only the new chunk can complete a message: a large response arriving in
    // many pipe chunks must not re-split the whole accumulated buffer each time.
    if (this.buf.length + chunk.length > 16 * 1024 * 1024) { this.buf += chunk; this.lastError = "MCP message exceeds 16 MiB."; this.dispose(); return; }
    const newline = chunk.lastIndexOf("\n");
    if (newline < 0) { this.buf += chunk; return; }
    const complete = this.buf + chunk.slice(0, newline);
    this.buf = chunk.slice(newline + 1);
    for (const line of complete.split("\n")) {
      const t = line.trim();
      if (!t) {
        continue;
      }
      let msg: JsonRpcResponse;
      try {
        msg = JSON.parse(t);
      } catch {
        if (this.stdoutNoise.length < 5) this.stdoutNoise.push(t.slice(0, 300));
        this.log("stdout", t.slice(0, 8000));
        continue;
      }
      if (this.options.onLog) this.log("stdout", t.length > 600 ? `${t.slice(0, 600)}... (${t.length} chars)` : t);
      if (msg.method) { void this.handleServerMessage(msg); continue; }
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) {
          p.reject(new Error(msg.error.message));
        } else {
          p.resolve(msg.result);
        }
      }
    }
  }

  private async handleServerMessage(message: JsonRpcResponse): Promise<void> {
    try {
      if (message.method === "notifications/cancelled") { this.serverRequests.get(message.params?.requestId)?.abort(); return; }
      if (message.method === "notifications/tools/list_changed") { await this.refreshTools(); this.host?.notification?.(this.config.name, message.method, message.params); return; }
      if (message.method === "notifications/prompts/list_changed") this.promptsVersion++;
      if (message.id === undefined) { this.host?.notification?.(this.config.name, message.method!, message.params); return; }
      let result: unknown;
      if (message.method === "ping") result = {};
      else if (message.method === "elicitation/create") {
        const request = ElicitRequestSchema.parse(message);
        const controller = new AbortController(); this.serverRequests.set(message.id, controller);
        try { result = await this.host?.elicit?.(this.config.name, request.params, controller.signal) ?? { action: "decline" }; }
        finally { this.serverRequests.delete(message.id); }
      } else { this.writeServerResponse(message.id, undefined, { code: -32601, message: "Unsupported client request" }); return; }
      this.writeServerResponse(message.id, result);
    } catch (error) {
      if (message.id !== undefined) this.writeServerResponse(message.id, undefined, { code: -32603, message: error instanceof Error ? error.message : String(error) });
      else this.lastError = error instanceof Error ? error.message : String(error);
    }
  }
  private writeServerResponse(id: number | string, result?: unknown, error?: { code: number; message: string }): void {
    this.proc?.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, ...(error ? { error } : { result }) }) + "\n", () => {});
  }

  private _request(method: string, params: any, signal?: AbortSignal, timeoutMs = 300_000): Promise<any> {
    if (signal?.aborted) return Promise.reject(new Error("aborted: MCP request"));
    if (this.config.transport !== "stdio") return this.remoteRequest(method, params, signal, timeoutMs);
    if (!this.proc || this.proc.stdin.destroyed) return Promise.reject(new Error("MCP connection is closed"));
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error, value?: any) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.pending.delete(id);
        if (error) reject(error); else resolve(value);
      };
      const cancel = (reason: string) => {
        if (settled) return;
        // MCP cancellation is advisory: the server may already have committed
        // an action. Never imply that settling the local promise rolls it back.
        if (method !== "initialize") this._notify("notifications/cancelled", { requestId: id, reason });
        finish(new Error(`${reason}; server cancellation is best effort`));
      };
      const onAbort = () => cancel("aborted: MCP request");
      const timer = setTimeout(() => cancel(`timeout: MCP ${method}`), timeoutMs);
      this.pending.set(id, { resolve: (value) => finish(undefined, value), reject: (error) => finish(error) });
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        this.proc!.stdin.write(payload, (error) => { if (error) finish(error); });
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private async remoteRequest(method: string, params: any, signal?: AbortSignal, timeout = 300_000): Promise<any> {
    const client = this.client;
    if (!client || this.disposed) throw new Error("MCP connection is closed");
    const options = { signal, timeout, maxTotalTimeout: timeout, onprogress: (progress: unknown) => this.host?.notification?.(this.config.name, "notifications/progress", progress) };
    try {
      switch (method) {
        case "tools/list": return await client.listTools(params, options);
        case "tools/call": return await client.callTool(params, CallToolResultSchema, options);
        case "resources/list": return await client.listResources(params, options);
        case "resources/templates/list": return await client.listResourceTemplates(params, options);
        case "prompts/list": return await client.listPrompts(params, options);
        case "prompts/get": return await client.getPrompt(params, options);
        case "resources/read": return await client.readResource(params, options);
        default: throw new Error(`Unsupported remote MCP request ${method}`);
      }
    } catch (error) {
      if (error instanceof UnauthorizedError || error instanceof McpAuthRequiredError) { this.authState = "required"; this.connected = false; }
      if (signal?.aborted) throw new Error("aborted: MCP request; server cancellation is best effort");
      throw error;
    }
  }

  private _notify(method: string, params: any) {
    const payload = JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n";
    try {
      if (!this.proc?.stdin.destroyed) this.proc?.stdin.write(payload, () => { /* close handler settles requests */ });
    } catch { /* cancellation notifications are best effort */ }
  }
}

/** Reconnect policy for servers that were up and then went away. */
export const MCP_RECONNECT = { baseMs: 1000, maxMs: 60_000, maxAttempts: 6 } as const;
export function mcpReconnectDelay(attempt: number): number { return Math.min(MCP_RECONNECT.maxMs, MCP_RECONNECT.baseMs * 2 ** Math.max(0, attempt)); }

export interface McpServerStatus { reconnect?: "pending" | "failed"; name: string; connected: boolean; toolCount: number; tools: string[]; error?: string; authState: McpAuthState; scope: "user" | "project"; failure?: McpFailure; instructions?: string }

/** Manages all configured MCP connections. */
/** `mcp__<server>__<tool>` restricted to what every provider accepts as a function name (`^[a-zA-Z0-9_-]{1,64}$`). */
const cleanMcpPart = (value: string) => value.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "x";

/**
 * Server names that become the same `mcp__<server>__` prefix once cleaned ("github" and "github.", or names that differ
 * only in case: approval rules ignore case) must not share it, or an allow rule written for one server would cover the
 * other. The first name in `names` keeps the plain prefix; every later one gets a tag derived from its own raw name
 * (so the tag does not depend on which server connected first). Returns raw name -> tag ("" for the keeper).
 */
export function mcpServerTags(names: readonly string[]): Map<string, string> {
  const tags = new Map<string, string>();
  const seen = new Set<string>();
  for (const name of names) {
    if (tags.has(name)) continue;
    const key = cleanMcpPart(name).toLowerCase();
    tags.set(name, seen.has(key) ? createHash("sha256").update(name).digest("hex").slice(0, 6) : "");
    seen.add(key);
  }
  return tags;
}

export function providerSafeMcpName(server: string, tool: string, taken?: Set<string>, serverTag = ""): string {
  const s = cleanMcpPart(server);
  const t = cleanMcpPart(tool);
  // A colliding server keeps its tag whatever gets shortened.
  const tag = serverTag ? `_${cleanMcpPart(serverTag)}` : "";
  // Keep a tool's identity when the whole name must be shortened: trim the server first, then the tool.
  const room = 64 - "mcp____".length;
  let sPart = s + tag;
  let tPart = t;
  if (sPart.length + tPart.length > room) {
    sPart = s.slice(0, Math.max(8, room - tPart.length - tag.length)) + tag;
    tPart = tPart.slice(0, room - sPart.length);
  }
  let name = `mcp__${sPart}__${tPart}`;
  if (taken) {
    for (let i = 2; taken.has(name); i++) {
      const suffix = `_${i}`;
      name = `mcp__${sPart}__${tPart.slice(0, Math.max(1, room - sPart.length - suffix.length))}${suffix}`;
    }
    taken.add(name);
  }
  return name;
}

export class McpManager {
  private host?: McpHost;
  private connections = new Map<string, McpConnection>();
  private syncing: Promise<void> = Promise.resolve();
  private generation = 0;
  /** Folder the stdio servers should run in; undefined = whatever the host has open. */
  private root?: string;
  /** `rebindRoot(undefined)` was called: the app is in a no-folder chat, whatever scope the caller runs in. */
  private noFolder = false;
  private lastConfigs: McpServerConfig[] = [];
  private projectNames = new Set<string>();
  /** Every configured server name of the last sync (disabled ones included), user servers first. */
  private configuredNames: string[] = [];
  private reportedCollisions = new Set<string>();
  private deferredRebind?: { isBusy: () => boolean };
  private reconnects = new Map<string, { attempts: number; timer?: ReturnType<typeof setTimeout>; failed: boolean }>();
  private reconnecting = new Map<string, Promise<boolean>>();

  configureHost(host: McpHost): void { this.host = host; }

  /** The server definitions last applied by `sync` (settings and plugins): what counts as "saved" for the test runner's confirmation. */
  savedConfigs(): readonly McpServerConfig[] { return this.lastConfigs; }

  /** Supplies the project-scoped servers of the open folder; merged into every sync (user servers win name collisions). */
  private projectProvider?: () => Promise<McpServerConfig[]> = () => this.openFolderProjectServers();
  private lastProjectSignature = "[]";

  /** Default provider: the servers declared by the open folder (none in a no-folder chat). */
  private async openFolderProjectServers(): Promise<McpServerConfig[]> {
    const root = this.root ?? (this.noFolder || !hasWorkspaceFolder() ? undefined : getWorkspaceRoot());
    if (!root) return [];
    return readProjectServers(root, userContentDir());
  }
  private async projectSignature(): Promise<string> {
    try { return JSON.stringify(await this.projectProvider?.() ?? []); } catch { return "[]"; }
  }
  setProjectServersProvider(provider: (() => Promise<McpServerConfig[]>) | undefined): void { this.projectProvider = provider; }
  /** Re-read project servers and apply them (the folder changed or the project file was edited). */
  refreshProjectServers(): Promise<void> { return this.sync(this.lastConfigs); }

  /**
   * The workspace folder changed: restart stdio servers that were started in another folder. While a run
   * is active the restart waits for `notifyIdle()` (a restart would kill a tool call in flight).
   * Servers are global, so a run of the previous folder that keeps using one only sees a different cwd.
   */
  async rebindRoot(root: string | undefined, isBusy: () => boolean = () => false): Promise<void> {
    this.root = root ? path.resolve(root) : undefined;
    this.noFolder = !root;
    if (isBusy()) { this.deferredRebind = { isBusy }; return; }
    this.deferredRebind = undefined;
    await this.restartStale();
  }

  /** Call when the last active run ends: applies a deferred `rebindRoot`. */
  async notifyIdle(): Promise<void> {
    const deferred = this.deferredRebind;
    if (!deferred || deferred.isBusy()) return;
    this.deferredRebind = undefined;
    await this.restartStale();
  }

  /**
   * Evaluated outside any conversation scope: notifyIdle runs inside the finishing run's
   * `withWorkspaceRoot`, which would otherwise make the previous folder look current.
   */
  private wantedCwd(): string {
    if (this.root) return this.root;
    return this.noFolder ? withNoWorkspace(() => getWorkspaceRoot()) : getWorkspaceRoot();
  }

  private async restartStale(): Promise<void> {
    const wanted = this.wantedCwd();
    let restarted = false;
    for (const [name, conn] of this.connections) {
      if (conn.config.transport !== "stdio" || conn.fixedCwd || conn.cwdRoot === undefined || conn.cwdRoot === wanted) continue;
      conn.dispose();
      this.connections.delete(name);
      restarted = true;
    }
    // A different folder may declare different project servers.
    const signature = await this.projectSignature();
    if (restarted || signature !== this.lastProjectSignature) await this.sync(this.lastConfigs);
  }

  sync(configs: McpServerConfig[]): Promise<void> {
    this.lastConfigs = configs;
    const snapshot = structuredClone(configs);
    const generation = this.generation;
    const next = this.syncing.catch(() => {}).then(async () => {
      let project: McpServerConfig[] = [];
      try { project = await this.projectProvider?.() ?? []; } catch { /* unreadable project file */ }
      this.lastProjectSignature = JSON.stringify(project);
      const taken = new Set(snapshot.map((config) => config.name.toLowerCase()));
      const merged = [...snapshot, ...project.filter((config) => !taken.has(config.name.toLowerCase())).map((config) => structuredClone({ ...config, scope: "project" as const }))];
      this.projectNames = new Set(merged.filter((config) => config.scope === "project").map((config) => config.name));
      this.configuredNames = merged.map((config) => config.name);
      return this.applyConfigs(merged, generation);
    });
    this.syncing = next;
    return next;
  }

  /** Wait for in-flight connects (startup sync runs in the background), but never
   * longer than `timeoutMs`: a slow server must not stall the first message. */
  async whenSettled(timeoutMs: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.syncing.catch(() => {}),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); }),
    ]);
    clearTimeout(timer);
  }

  private async applyConfigs(configs: McpServerConfig[], generation: number): Promise<void> {
    if (generation !== this.generation) return;
    // Dispose connections no longer present or disabled.
    for (const [name, conn] of this.connections) {
      const cfg = configs.find((c) => c.name === name);
      const changed = !cfg || !cfg.enabled || JSON.stringify(cfg) !== JSON.stringify(conn.config);
      // A connection that is mid sign-in is not broken; disposing it would abort the user's OAuth flow.
      if (!changed && conn.authState === "authorizing") continue;
      if (changed || !conn.connected) {
        conn.dispose();
        this.connections.delete(name);
        this.cancelReconnect(name);
      }
    }
    // Connect new enabled servers in parallel: one slow server (up to its
    // connect timeout) no longer delays every server after it.
    const pending: Promise<void>[] = [];
    for (const cfg of configs) {
      if (generation !== this.generation) break;
      if (!cfg.enabled || this.connections.has(cfg.name)) {
        continue;
      }
      const conn = this.newConnection(cfg);
      this.connections.set(cfg.name, conn);
      pending.push(conn.connect(cfg.timeoutMs).catch((e) => {
        conn.lastError = e instanceof Error ? e.message : String(e);
        conn.dispose();
      }));
    }
    await Promise.all(pending);
  }

  private newConnection(cfg: McpServerConfig): McpConnection {
    const conn = new McpConnection(cfg, this.host, this.root ?? (this.noFolder ? this.wantedCwd() : undefined));
    conn.onUnexpectedClose = () => { if (this.connections.get(cfg.name) === conn) this.scheduleReconnect(cfg.name); };
    return conn;
  }

  private cancelReconnect(name: string): void {
    const state = this.reconnects.get(name);
    if (state?.timer) clearTimeout(state.timer);
    this.reconnects.delete(name);
  }

  /** Bounded exponential backoff after a crash; the server shows as failed once the attempts are used up. */
  private scheduleReconnect(name: string): void {
    const state = this.reconnects.get(name) ?? { attempts: 0, failed: false };
    this.reconnects.set(name, state);
    if (state.timer) return;
    if (state.attempts >= MCP_RECONNECT.maxAttempts) { state.failed = true; return; }
    state.failed = false;
    const timer = setTimeout(() => {
      state.timer = undefined;
      void this.reconnect(name).then((ok) => {
        if (!ok) { this.scheduleReconnect(name); return; }
        // A server that connects and dies again keeps its attempt count: only a stable connection earns a clean slate.
        const stable = setTimeout(() => { if (this.reconnects.get(name) === state && !state.timer) this.reconnects.delete(name); }, 60_000);
        stable.unref?.();
      });
    }, mcpReconnectDelay(state.attempts++));
    timer.unref?.();
    state.timer = timer;
  }

  /** Replace a dropped connection with a fresh one. Resolves true when the server is connected again. */
  reconnect(name: string): Promise<boolean> {
    const running = this.reconnecting.get(name);
    if (running) return running;
    const work = (async () => {
      const old = this.connections.get(name);
      if (!old || !old.everConnected || old.authState === "authorizing" || old.authState === "required") return false;
      if (old.connected) return true;
      const generation = this.generation;
      const conn = this.newConnection(old.config);
      old.dispose();
      this.connections.set(name, conn);
      try {
        await conn.connect(old.config.timeoutMs);
        if (generation !== this.generation || this.connections.get(name) !== conn) { conn.dispose(); return false; }
        return true;
      } catch (error) {
        conn.lastError = error instanceof Error ? error.message : String(error);
        conn.everConnected = true; // keep the reconnect policy: it was up before
        const tools = old.tools; conn.tools = tools;
        conn.dispose();
        return false;
      }
    })().finally(() => { this.reconnecting.delete(name); });
    this.reconnecting.set(name, work);
    return work;
  }

  /**
   * Returns all tools across connected servers, namespaced as `mcp__<server>__<tool>`. Providers only accept
   * `^[a-zA-Z0-9_-]{1,64}$` as a function name, so any other character in a server or tool name (spaces, dots,
   * colons, `plugin:x:y`) becomes `_`, long names are shortened, and collisions get a numeric suffix.
   */
  listTools(): { qualifiedName: string; server: string; tool: McpToolDef }[] {
    const out: { qualifiedName: string; server: string; tool: McpToolDef }[] = [];
    const taken = new Set<string>();
    const tags = this.serverTags();
    for (const [name, conn] of this.connections) {
      if (!conn.connected) {
        continue;
      }
      for (const tool of conn.tools) {
        out.push({ qualifiedName: providerSafeMcpName(name, tool.name, taken, tags.get(name)), server: name, tool });
      }
    }
    return out;
  }

  /**
   * Tags for servers whose cleaned name collides with another one (see `mcpServerTags`). Judged over every configured
   * server, disabled or disconnected ones included, with the user's own servers ahead of project ones: a project file
   * cannot take over the prefix (and so the allow rules) of a server the user set up, and a name does not move when
   * another server drops.
   */
  private serverTags(): Map<string, string> {
    const names = [...this.configuredNames, ...[...this.connections.keys()].filter((name) => !this.configuredNames.includes(name))];
    const ordered = [...names.filter((name) => !this.projectNames.has(name)), ...names.filter((name) => this.projectNames.has(name))];
    const tags = mcpServerTags(ordered);
    for (const [name, tag] of tags) {
      if (!tag || this.reportedCollisions.has(name)) continue;
      this.reportedCollisions.add(name);
      const keeper = ordered.find((other) => cleanMcpPart(other).toLowerCase() === cleanMcpPart(name).toLowerCase());
      console.warn(`[mcp] server ${JSON.stringify(name)} cleans to the same tool prefix as ${JSON.stringify(keeper)}; its tools are exposed as mcp__${cleanMcpPart(name)}_${tag}__*`);
    }
    return tags;
  }

  /** Tools of servers that dropped but can be reconnected (their last catalog is still known). */
  private findDroppedTool(qualifiedName: string): { qualifiedName: string; server: string; tool: McpToolDef } | undefined {
    const tags = this.serverTags();
    for (const [name, conn] of this.connections) {
      if (conn.connected || !conn.everConnected) continue;
      for (const tool of conn.tools) if (providerSafeMcpName(name, tool.name, undefined, tags.get(name)) === qualifiedName) return { qualifiedName, server: name, tool };
    }
    return undefined;
  }

  async callTool(qualifiedName: string, args: any, signal?: AbortSignal): Promise<string> {
    return formatMcpToolResult(await this.callToolDetailed(qualifiedName, args, signal));
  }

  async callToolDetailed(qualifiedName: string, args: any, signal?: AbortSignal): Promise<McpToolResult> {
    const failure = (text: string): McpToolResult => ({ isError: true, content: [{ type: "text", text }] });
    // The sanitized name is what the model sees: find the real server and tool behind it.
    const listed = this.listTools().find(t => t.qualifiedName === qualifiedName) ?? this.findDroppedTool(qualifiedName);
    const m = listed ? undefined : qualifiedName.match(/^mcp__(.+?)__(.+)$/);
    if (!listed && !m) {
      return failure(`invalid MCP tool name ${qualifiedName}`);
    }
    const serverName = listed ? listed.server : m![1];
    const toolName = listed ? listed.tool.name : m![2];
    let conn = this.connections.get(serverName);
    // A crashed server is brought back on demand instead of staying dead until the next settings change.
    if (conn && !conn.connected && conn.everConnected) {
      if (await this.reconnect(serverName)) { this.cancelReconnect(serverName); conn = this.connections.get(serverName); }
    }
    if (!conn || !conn.connected) {
      return failure(`MCP server ${serverName} not connected${conn?.lastError ? `: ${conn.lastError}` : ""}`);
    }
    try {
      return await conn.callToolDetailed(toolName, args, signal);
    } catch (e) {
      return failure(e instanceof Error ? e.message : String(e));
    }
  }

  async login(name: string): Promise<void> {
    const connection = this.connections.get(name);
    if (!connection) throw new Error(`MCP server ${name} is not configured or enabled.`);
    await connection.login();
  }

  async logout(name: string): Promise<void> {
    const connection = this.connections.get(name);
    if (!connection) throw new Error(`MCP server ${name} is not configured or enabled.`);
    await connection.logout();
  }

  /** List resources across all connected servers, namespaced by server. */
  async listResources(signal?: AbortSignal): Promise<{ server: string; uri: string; name?: string; description?: string; mimeType?: string }[]> {
    const out: { server: string; uri: string; name?: string; description?: string; mimeType?: string }[] = [];
    for (const [name, conn] of this.connections) {
      if (signal?.aborted) throw new Error("aborted: MCP resource listing");
      if (!conn.connected) continue;
      try {
        for (const r of await conn.listResources(signal)) out.push({ server: name, ...r });
      } catch (error) {
        if (signal?.aborted) throw error;
        /* server may not support resources */
      }
    }
    return out;
  }

  async readResource(server: string, uri: string, signal?: AbortSignal): Promise<string> {
    const conn = this.connections.get(server);
    if (!conn || !conn.connected) return `error: MCP server ${server} not connected`;
    try {
      return await conn.readResource(uri, signal);
    } catch (e) {
      return `error: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  async readResourceContents(server: string, uri: string, signal?: AbortSignal): Promise<ReadResourceResult> {
    const connection = this.connections.get(server);
    if (!connection?.connected) throw new Error(`MCP server ${server} not connected`);
    return connection.readResourceContents(uri, signal);
  }

  async listResourceTemplates(signal?: AbortSignal): Promise<Array<McpResourceTemplate & { server: string }>> {
    const templates: Array<McpResourceTemplate & { server: string }> = [];
    for (const [name, connection] of this.connections) {
      signal?.throwIfAborted();
      if (!connection.connected) continue;
      try { for (const template of await connection.listResourceTemplates(signal)) templates.push({ server: name, ...template }); }
      catch (error) { if (signal?.aborted) throw error; /* Templates are optional. */ }
    }
    return templates;
  }

  /** Changes whenever the set of connected servers, a connection or a server's prompt list notification changes. */
  promptRevision(): string {
    const parts: string[] = [];
    for (const [name, conn] of this.connections) if (conn.connected) parts.push(`${name}#${conn.uid}:${conn.promptsVersion}`);
    return parts.join("|");
  }

  /** Prompts of every connected server. A server without prompt support, or one that fails, contributes nothing. */
  async listPrompts(signal?: AbortSignal): Promise<McpServerPrompts[]> {
    const connected = [...this.connections].filter(([, conn]) => conn.connected);
    const lists = await Promise.all(connected.map(async ([server, conn]): Promise<McpServerPrompts | undefined> => {
      try { return { server, scope: this.projectNames.has(server) ? "project" : "user", prompts: await conn.listPrompts(signal) }; }
      catch { return undefined; }
    }));
    return lists.filter((entry): entry is McpServerPrompts => !!entry && entry.prompts.length > 0);
  }

  /** Runs prompts/get on a server, bringing a crashed one back first. Throws when the server is unavailable. */
  async getPrompt(server: string, name: string, args: Record<string, string> = {}, signal?: AbortSignal): Promise<McpPromptResult> {
    let conn = this.connections.get(server);
    if (conn && !conn.connected && conn.everConnected) {
      if (await this.reconnect(server)) { this.cancelReconnect(server); conn = this.connections.get(server); }
    }
    if (!conn || !conn.connected) throw new Error(`MCP server ${server} not connected${conn?.lastError ? `: ${conn.lastError}` : ""}`);
    return conn.getPrompt(name, args, signal);
  }

  status(): McpServerStatus[] {
    const out: McpServerStatus[] = [];
    for (const [name, conn] of this.connections) {
      const failure = !conn.connected && conn.lastError ? classifyMcpFailure(new Error(conn.lastError), conn.failureContext(conn.config.timeoutMs)) : undefined;
      out.push({ name, connected: conn.connected, toolCount: conn.tools.length, tools: conn.tools.map((t) => t.name), error: conn.lastError, authState: conn.authState, scope: this.projectNames.has(name) ? "project" : "user", ...(conn.instructions ? { instructions: conn.instructions } : {}), ...(this.reconnects.has(name) ? { reconnect: this.reconnects.get(name)!.failed ? "failed" as const : "pending" as const } : {}), ...(failure ? { failure } : {}) });
    }
    return out;
  }

  disposeAll() {
    this.generation++;
    for (const name of [...this.reconnects.keys()]) this.cancelReconnect(name);
    for (const conn of this.connections.values()) {
      conn.dispose();
    }
    this.connections.clear();
  }
}

export const mcpManager = new McpManager();
