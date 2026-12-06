/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/** Editable draft of an MCP server (what the Add/Edit dialog works on) and its pure helpers. */

import type { McpServerConfig } from "./features";
import { MCP_ENV_KEY_PATTERN, MCP_HEADER_NAME_PATTERN, MCP_SECRET_KEY_PATTERN, mcpNameTaken, validateMcpServerConfig } from "./mcpValidate";

export interface KeyValueRow { id: string; key: string; value: string; }
export type McpAuthMode = "none" | "bearer" | "headers" | "oauth";

export interface McpDraft {
  name: string;
  description: string;
  scope: "user" | "project";
  enabled: boolean;
  transport: McpServerConfig["transport"];
  command: string;
  args: KeyValueRow[];
  cwd: string;
  env: KeyValueRow[];
  url: string;
  auth: McpAuthMode;
  bearer: string;
  headers: KeyValueRow[];
  oauthClientId: string;
  oauthScopes: string;
  timeoutMs: string;
}

let counter = 0;
export const rowId = () => `r${++counter}`;
export const isSecretKey = (key: string) => MCP_SECRET_KEY_PATTERN.test(key);

export function emptyDraft(scope: "user" | "project" = "user"): McpDraft {
  return { name: "", description: "", scope, enabled: true, transport: "stdio", command: "", args: [], cwd: "", env: [], url: "", auth: "none", bearer: "", headers: [], oauthClientId: "", oauthScopes: "", timeoutMs: "" };
}

const rowsOf = (record: Record<string, string> | undefined): KeyValueRow[] => Object.entries(record ?? {}).map(([key, value]) => ({ id: rowId(), key, value }));

export function draftFromConfig(config: Partial<McpServerConfig>): McpDraft {
  const draft = emptyDraft(config.scope === "project" ? "project" : "user");
  draft.name = config.name ?? "";
  draft.description = config.description ?? "";
  draft.enabled = config.enabled !== false;
  draft.transport = config.transport ?? "stdio";
  draft.command = config.command ?? "";
  draft.args = (config.args ?? []).map((value) => ({ id: rowId(), key: "", value }));
  draft.cwd = config.cwd ?? "";
  draft.env = rowsOf(config.env);
  draft.url = config.url ?? "";
  draft.timeoutMs = config.timeoutMs ? String(config.timeoutMs) : "";
  const headers = { ...(config.headers ?? {}) };
  const authKey = Object.keys(headers).find((key) => key.toLowerCase() === "authorization");
  if (config.oauth) {
    draft.auth = "oauth";
    draft.oauthClientId = config.oauth.clientId ?? "";
    draft.oauthScopes = (config.oauth.scopes ?? []).join(" ");
    draft.headers = rowsOf(headers);
  } else if (authKey && Object.keys(headers).length === 1 && /^Bearer\s+\S/i.test(headers[authKey])) {
    draft.auth = "bearer";
    draft.bearer = headers[authKey].replace(/^Bearer\s+/i, "");
  } else if (Object.keys(headers).length) {
    draft.auth = "headers";
    draft.headers = rowsOf(headers);
  }
  return draft;
}

const recordOf = (rows: KeyValueRow[]): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const row of rows) if (row.key.trim() || row.value) out[row.key.trim()] = row.value;
  return out;
};

/** Raw (unvalidated) config for validateMcpServerConfig / saving. */
export function draftToConfig(draft: McpDraft): Record<string, unknown> {
  const base: Record<string, unknown> = { name: draft.name.trim(), transport: draft.transport, enabled: draft.enabled, scope: draft.scope };
  if (draft.description.trim()) base.description = draft.description.trim();
  if (draft.timeoutMs.trim()) base.timeoutMs = Number(draft.timeoutMs);
  if (draft.transport === "stdio") {
    base.command = draft.command.trim();
    const args = draft.args.map((row) => row.value);
    if (args.length) base.args = args;
    if (draft.cwd.trim()) base.cwd = draft.cwd.trim();
    const env = recordOf(draft.env);
    if (Object.keys(env).length) base.env = env;
  } else {
    base.url = draft.url.trim();
    let headers: Record<string, string> = {};
    if (draft.auth === "bearer" && draft.bearer.trim()) headers = { Authorization: `Bearer ${draft.bearer.trim()}` };
    else if (draft.auth === "headers" || draft.auth === "oauth") headers = recordOf(draft.headers);
    if (Object.keys(headers).length) base.headers = headers;
    if (draft.auth === "oauth") {
      const scopes = draft.oauthScopes.split(/\s+/).filter(Boolean);
      base.oauth = { ...(draft.oauthClientId.trim() ? { clientId: draft.oauthClientId.trim() } : {}), ...(scopes.length ? { scopes } : {}) };
    }
  }
  return base;
}

export interface DraftContext { existingNames: readonly string[]; original?: string; hasFolder: boolean; }
export interface DraftValidation { ok: boolean; errors: Record<string, string>; config?: McpServerConfig; }

export function validateDraft(draft: McpDraft, context: DraftContext): DraftValidation {
  const errors: Record<string, string> = {};
  const raw = draftToConfig(draft);
  const checked = validateMcpServerConfig(raw);
  if (!checked.ok) for (const issue of checked.errors) errors[issue.field] ??= issue.message;
  if (!errors.name && mcpNameTaken(draft.name, context.existingNames, context.original)) errors.name = "A server with this name already exists.";
  if (draft.scope === "project" && !context.hasFolder) errors.scope = "Open a folder to save a project-level server.";
  if (draft.transport === "stdio") {
    const seen = new Set<string>();
    for (const row of draft.env) {
      if (!row.key.trim() && !row.value) continue;
      if (!row.key.trim()) { errors.env = "Every variable needs a name."; break; }
      if (!MCP_ENV_KEY_PATTERN.test(row.key.trim())) { errors.env = `"${row.key}" is not a valid variable name.`; break; }
      const upper = row.key.trim().toUpperCase();
      if (seen.has(upper)) { errors.env = `"${row.key}" is defined twice.`; break; }
      seen.add(upper);
    }
  } else {
    if (draft.auth === "bearer" && !draft.bearer.trim()) errors.bearer = "Enter the bearer token.";
    if (draft.auth === "headers" || draft.auth === "oauth") {
      const seen = new Set<string>();
      for (const row of draft.headers) {
        if (!row.key.trim() && !row.value) continue;
        if (!row.key.trim()) { errors.headers = "Every header needs a name."; break; }
        if (!MCP_HEADER_NAME_PATTERN.test(row.key.trim())) { errors.headers = `"${row.key}" is not a valid header name.`; break; }
        if (seen.has(row.key.trim().toLowerCase())) { errors.headers = `Header "${row.key}" is defined twice.`; break; }
        seen.add(row.key.trim().toLowerCase());
      }
    }
  }
  const ok = Object.keys(errors).length === 0 && checked.ok;
  return { ok, errors, config: ok && checked.ok ? ({ ...checked.config, enabled: draft.enabled } as McpServerConfig) : undefined };
}

/** "Will run: ..." line, with arguments quoted the way a shell would need. */
export function commandLine(command: string, args: readonly string[]): string {
  const quote = (value: string) => (value === "" || /[\s"'&|<>^]/.test(value) ? `"${value.replace(/(["\\])/g, "\\$1")}"` : value);
  return [command, ...args].map(quote).join(" ");
}

/**
 * Split a pasted command line into words. Handles single and double quotes and a backslash before a space, quote
 * or backslash; any other backslash (Windows paths) is literal.
 */
export function splitCommandLine(line: string): string[] {
  const words: string[] = [];
  let current = "";
  let quote: "'" | '"' | "" = "";
  let started = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote) {
      if (char === quote) { quote = ""; continue; }
      if (quote === '"' && char === "\\" && (line[i + 1] === '"' || line[i + 1] === "\\")) { current += line[++i]; continue; }
      current += char;
      continue;
    }
    if (char === '"' || char === "'") { quote = char; started = true; continue; }
    if (char === "\\" && (line[i + 1] === " " || line[i + 1] === '"' || line[i + 1] === "'" || line[i + 1] === "\\")) { current += line[++i]; started = true; continue; }
    if (/\s/.test(char)) { if (started || current) { words.push(current); current = ""; started = false; } continue; }
    current += char;
    started = true;
  }
  if (started || current) words.push(current);
  return words;
}

/** Display form of a secret value. */
export const maskValue = (value: string) => (value ? "•".repeat(Math.min(12, Math.max(6, value.length))) : "");
