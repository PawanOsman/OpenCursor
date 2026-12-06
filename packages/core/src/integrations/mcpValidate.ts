/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/*
 * MCP server config validation. Pure and dependency free: packages/ui/src/settings/mcpValidate.ts re-exports this
 * module.
 * The Settings page validates for instant feedback; core re-validates everything it receives (the page is untrusted).
 */

export interface McpConfigIssue { field: string; message: string; }
export interface NormalizedMcpConfig {
  name: string;
  transport: "stdio" | "sse" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  oauth?: { clientId?: string; scopes?: string[] };
  cwd?: string;
  timeoutMs?: number;
  scope?: "user" | "project";
  description?: string;
  enabled: boolean;
}
export type McpValidation = { ok: true; config: NormalizedMcpConfig } | { ok: false; errors: McpConfigIssue[] };

export const MCP_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;
export const MCP_ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const MCP_HEADER_NAME_PATTERN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
export const MCP_SECRET_KEY_PATTERN = /key|token|secret|pass|auth|credential/i;
export const MCP_LIMITS = { args: 200, argBytes: 8192, env: 100, envValueBytes: 32768, headers: 50, headerValueBytes: 8192, commandBytes: 8192, urlBytes: 4096, description: 500, minTimeoutMs: 1000, maxTimeoutMs: 300_000, defaultTimeoutMs: 15_000 } as const;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Same rules as validateMcpRemoteUrl (core/integrations/mcpOAuth.ts) without throwing. Returns an error message or undefined. */
export function mcpUrlProblem(value: string): string | undefined {
  let url: URL;
  try { url = new URL(value); } catch { return "Enter a full URL such as https://example.com/mcp."; }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) return "Use HTTPS, or HTTP only for localhost.";
  if (url.username || url.password) return "Credentials in the URL are not supported; use a bearer token, headers or OAuth.";
  return undefined;
}

export function validateMcpServerConfig(raw: unknown, options: { requireName?: boolean } = {}): McpValidation {
  const errors: McpConfigIssue[] = [];
  const fail = (field: string, message: string) => { errors.push({ field, message }); };
  if (!isRecord(raw)) return { ok: false, errors: [{ field: "config", message: "The server definition must be an object." }] };
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (options.requireName !== false && !MCP_NAME_PATTERN.test(name)) fail("name", name ? "Use letters, digits, spaces, dots, dashes or underscores (max 64)." : "A name is required.");
  const transport = raw.transport === "sse" || raw.transport === "http" || raw.transport === "stdio" ? raw.transport : undefined;
  if (!transport) fail("transport", "Choose stdio, streamable HTTP or SSE.");
  const config: NormalizedMcpConfig = { name, transport: transport ?? "stdio", enabled: raw.enabled !== false };

  if (transport === "stdio") {
    const command = typeof raw.command === "string" ? raw.command.trim() : "";
    if (!command) fail("command", "A command is required.");
    else if (command.length > MCP_LIMITS.commandBytes || command.includes("\0") || /[\r\n]/.test(command)) fail("command", "The command is not valid.");
    else config.command = command;
    if (raw.args !== undefined) {
      if (!Array.isArray(raw.args)) fail("args", "Arguments must be a list.");
      else if (raw.args.length > MCP_LIMITS.args) fail("args", `At most ${MCP_LIMITS.args} arguments.`);
      else if (raw.args.some((arg) => typeof arg !== "string" || arg.length > MCP_LIMITS.argBytes || arg.includes("\0"))) fail("args", "Every argument must be text under 8 KiB.");
      else config.args = raw.args as string[];
    }
    if (raw.cwd !== undefined && raw.cwd !== "") {
      if (typeof raw.cwd !== "string" || raw.cwd.includes("\0") || raw.cwd.length > 1024) fail("cwd", "The working directory is not valid.");
      else config.cwd = raw.cwd.trim();
    }
    if (raw.env !== undefined) {
      if (!isRecord(raw.env)) fail("env", "Environment variables must be key/value pairs.");
      else {
        const entries = Object.entries(raw.env);
        if (entries.length > MCP_LIMITS.env) fail("env", `At most ${MCP_LIMITS.env} environment variables.`);
        const env: Record<string, string> = {};
        for (const [key, value] of entries) {
          if (!MCP_ENV_KEY_PATTERN.test(key)) { fail("env", `"${key}" is not a valid variable name.`); continue; }
          if (typeof value !== "string" || value.length > MCP_LIMITS.envValueBytes || value.includes("\0")) { fail("env", `The value of ${key} must be text.`); continue; }
          env[key] = value;
        }
        if (Object.keys(env).length) config.env = env;
      }
    }
  } else if (transport) {
    const url = typeof raw.url === "string" ? raw.url.trim() : "";
    if (!url) fail("url", "A server URL is required.");
    else if (url.length > MCP_LIMITS.urlBytes) fail("url", "The URL is too long.");
    else {
      const problem = mcpUrlProblem(url);
      if (problem) fail("url", problem); else config.url = url;
    }
    if (raw.headers !== undefined) {
      if (!isRecord(raw.headers)) fail("headers", "Headers must be name/value pairs.");
      else {
        const entries = Object.entries(raw.headers);
        if (entries.length > MCP_LIMITS.headers) fail("headers", `At most ${MCP_LIMITS.headers} headers.`);
        const headers: Record<string, string> = {};
        const seen = new Set<string>();
        for (const [key, value] of entries) {
          if (!MCP_HEADER_NAME_PATTERN.test(key)) { fail("headers", `"${key}" is not a valid header name.`); continue; }
          if (seen.has(key.toLowerCase())) { fail("headers", `Header "${key}" is defined twice.`); continue; }
          seen.add(key.toLowerCase());
          if (typeof value !== "string" || value.length > MCP_LIMITS.headerValueBytes || /[\r\n\0]/.test(value)) { fail("headers", `The value of ${key} must be single-line text.`); continue; }
          headers[key] = value;
        }
        if (Object.keys(headers).length) config.headers = headers;
      }
    }
    if (raw.oauth !== undefined) {
      if (!isRecord(raw.oauth)) fail("oauth", "OAuth settings must be an object.");
      else {
        const oauth: { clientId?: string; scopes?: string[] } = {};
        if (typeof raw.oauth.clientId === "string" && raw.oauth.clientId.trim()) oauth.clientId = raw.oauth.clientId.trim().slice(0, 512);
        if (Array.isArray(raw.oauth.scopes)) oauth.scopes = raw.oauth.scopes.filter((scope): scope is string => typeof scope === "string" && !!scope.trim() && scope.length < 256).slice(0, 50);
        config.oauth = oauth;
      }
    }
  }
  if (raw.timeoutMs !== undefined && raw.timeoutMs !== null && raw.timeoutMs !== "") {
    const timeout = Number(raw.timeoutMs);
    if (!Number.isFinite(timeout) || timeout < MCP_LIMITS.minTimeoutMs || timeout > MCP_LIMITS.maxTimeoutMs) fail("timeoutMs", `Timeout must be between ${MCP_LIMITS.minTimeoutMs} and ${MCP_LIMITS.maxTimeoutMs} ms.`);
    else config.timeoutMs = Math.round(timeout);
  }
  if (raw.scope !== undefined) {
    if (raw.scope !== "user" && raw.scope !== "project") fail("scope", "Scope must be user or project.");
    else config.scope = raw.scope;
  }
  if (raw.description !== undefined && raw.description !== "") {
    if (typeof raw.description !== "string") fail("description", "The description must be text.");
    else config.description = raw.description.trim().slice(0, MCP_LIMITS.description);
  }
  return errors.length ? { ok: false, errors } : { ok: true, config };
}

/** Case-insensitive uniqueness among existing names; `original` is the name being edited. */
export function mcpNameTaken(name: string, existing: readonly string[], original?: string): boolean {
  const wanted = name.trim().toLowerCase();
  return existing.some((candidate) => candidate.toLowerCase() === wanted && candidate.toLowerCase() !== (original ?? "").toLowerCase());
}
