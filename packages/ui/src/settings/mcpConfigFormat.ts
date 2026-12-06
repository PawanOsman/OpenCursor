/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/*
 * Import and export of MCP server definitions in the formats people copy around:
 * Claude Desktop (`mcpServers`), Cursor (`mcpServers` with url/headers), VS Code `mcp.json` (`servers`, `inputs`),
 * a single server object, a bare name->server map, `claude mcp add-json`, and a plain command line.
 */

import type { McpServerConfig } from "./features";
import { isSecretKey, splitCommandLine } from "./mcpDraft";

export interface ImportedServer { config: McpServerConfig; warnings: string[]; }
export interface ImportResult { servers: ImportedServer[]; warnings: string[]; error?: string; }

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const PLACEHOLDER = /\$\{(?:env|input|workspaceFolder|userHome|config|command|[A-Za-z_]+)(?::[^}]*)?\}|\$\{[A-Za-z_][A-Za-z0-9_]*\}/;

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) if (entry !== undefined && entry !== null && typeof entry !== "object") out[key] = String(entry);
  return Object.keys(out).length ? out : undefined;
}

function transportOf(entry: Record<string, unknown>): McpServerConfig["transport"] {
  const type = typeof entry.type === "string" ? entry.type.toLowerCase().replace(/[-_ ]/g, "") : typeof entry.transport === "string" ? entry.transport.toLowerCase().replace(/[-_ ]/g, "") : "";
  if (type === "sse") return "sse";
  if (type === "http" || type === "streamablehttp" || type === "streamable") return "http";
  if (type === "stdio" || type === "local") return "stdio";
  return typeof entry.url === "string" && typeof entry.command !== "string" ? "http" : "stdio";
}

export function serverFromEntry(name: string, entry: Record<string, unknown>): ImportedServer | undefined {
  const transport = transportOf(entry);
  const warnings: string[] = [];
  const config: McpServerConfig = { name: name.trim(), transport, enabled: entry.disabled !== true && entry.enabled !== false };
  if (transport === "stdio") {
    if (typeof entry.command !== "string" || !entry.command.trim()) return undefined;
    let command = entry.command.trim();
    let args = Array.isArray(entry.args) ? entry.args.map(String) : [];
    // `"command": "npx -y pkg"` without args: split it so it can actually run.
    if (!args.length && /\s/.test(command) && !/^[A-Za-z]:[\\/]/.test(command) && !/^["']/.test(command)) { const words = splitCommandLine(command); command = words[0]; args = words.slice(1); warnings.push("The command contained arguments; they were split into the argument list."); }
    config.command = command;
    if (args.length) config.args = args;
    const env = stringRecord(entry.env);
    if (env) config.env = env;
    if (typeof entry.cwd === "string" && entry.cwd) config.cwd = entry.cwd;
  } else {
    const url = typeof entry.url === "string" ? entry.url : typeof entry.serverUrl === "string" ? entry.serverUrl : "";
    if (!url.trim()) return undefined;
    config.url = url.trim();
    const headers = stringRecord(entry.headers) ?? stringRecord(entry.http_headers);
    if (headers) config.headers = headers;
    if (isRecord(entry.oauth)) config.oauth = { clientId: typeof entry.oauth.clientId === "string" ? entry.oauth.clientId : undefined, scopes: Array.isArray(entry.oauth.scopes) ? entry.oauth.scopes.map(String) : undefined };
  }
  const timeout = typeof entry.timeoutMs === "number" ? entry.timeoutMs : typeof entry.timeout === "number" ? (entry.timeout < 1000 ? entry.timeout * 1000 : entry.timeout) : undefined;
  if (timeout) config.timeoutMs = Math.round(timeout);
  if (typeof entry.description === "string" && entry.description) config.description = entry.description;
  if (PLACEHOLDER.test(JSON.stringify(entry))) warnings.push("Contains ${...} placeholders. They are kept literally and are not expanded by OpenCursor.");
  return { config, warnings };
}

function deriveName(words: string[]): string {
  const candidate = [...words].reverse().find((word) => !word.startsWith("-") && !/^(npx|uvx|node|python3?|docker|run|bunx|deno|-y)$/i.test(word)) ?? words[0] ?? "server";
  const cleaned = candidate.replace(/^@/, "").replace(/@[\w.^~-]+$/, "").split(/[\\/]/).filter(Boolean).slice(-1)[0] ?? "server";
  return cleaned.replace(/\.(js|mjs|cjs|ts|py)$/i, "").replace(/[^A-Za-z0-9 _.-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 48) || "server";
}

function fromCommandLine(text: string): ImportResult {
  let words = splitCommandLine(text.trim());
  let name = "";
  const warnings: string[] = [];
  // claude mcp add [--transport x] [-e K=V] [-s scope] name -- command args...
  if (words[0] === "claude" && words[1] === "mcp" && words[2] === "add") {
    const dash = words.indexOf("--");
    const head = words.slice(3, dash < 0 ? undefined : dash);
    const env: Record<string, string> = {};
    const positional: string[] = [];
    let transport = "";
    for (let i = 0; i < head.length; i++) {
      if (head[i] === "--transport" || head[i] === "-t") transport = head[++i] ?? "";
      else if (head[i] === "-e" || head[i] === "--env") { const [k, ...rest] = (head[++i] ?? "").split("="); if (k) env[k] = rest.join("="); }
      else if (head[i] === "-s" || head[i] === "--scope") i++;
      else if (head[i] === "-H" || head[i] === "--header") { positional.push(`__header:${head[++i] ?? ""}`); }
      else positional.push(head[i]);
    }
    const headerWords = positional.filter((word) => word.startsWith("__header:"));
    const plain = positional.filter((word) => !word.startsWith("__header:"));
    name = plain[0] ?? "";
    if (dash >= 0) {
      const command = words.slice(dash + 1);
      if (!command.length) return { servers: [], warnings, error: "No command after --." };
      const config: McpServerConfig = { name: name || deriveName(command), transport: "stdio", command: command[0], args: command.slice(1), enabled: true, ...(Object.keys(env).length ? { env } : {}) };
      return { servers: [{ config, warnings: [] }], warnings };
    }
    const url = plain[1];
    if (url && /^https?:/i.test(url)) {
      const headers: Record<string, string> = {};
      for (const word of headerWords) { const [k, ...rest] = word.slice("__header:".length).split(":"); if (k) headers[k.trim()] = rest.join(":").trim(); }
      const config: McpServerConfig = { name: name || deriveName([new URL(url).hostname]), transport: transport === "sse" ? "sse" : "http", url, enabled: true, ...(Object.keys(headers).length ? { headers } : {}) };
      return { servers: [{ config, warnings: [] }], warnings };
    }
    words = plain.slice(1);
  }
  if (!words.length) return { servers: [], warnings, error: "Nothing to import." };
  if (words.length === 1 && /^https?:\/\//i.test(words[0])) {
    return { servers: [{ config: { name: deriveName([new URL(words[0]).hostname]), transport: "http", url: words[0], enabled: true }, warnings: [] }], warnings };
  }
  return { servers: [{ config: { name: name || deriveName(words.slice(1)), transport: "stdio", command: words[0], args: words.slice(1), enabled: true }, warnings: [] }], warnings };
}

export function parseMcpImport(text: string): ImportResult {
  const trimmed = text.trim();
  if (!trimmed) return { servers: [], warnings: [], error: "Paste a JSON configuration or a command line." };
  if (!/^[{\[]/.test(trimmed)) {
    // `claude mcp add-json name '{...}'`
    const addJson = trimmed.match(/^claude\s+mcp\s+add-json\s+(?:-[-\w]+\s+\S+\s+)*("[^"]+"|'[^']+'|\S+)\s+([\s\S]+)$/);
    if (addJson) {
      const name = addJson[1].replace(/^["']|["']$/g, "");
      let body = addJson[2].trim();
      if ((body.startsWith("'") && body.endsWith("'")) || (body.startsWith('"') && body.endsWith('"') && body.includes("\\\""))) body = body.slice(1, -1);
      try {
        const entry: unknown = JSON.parse(body);
        const server = isRecord(entry) ? serverFromEntry(name, entry) : undefined;
        return server ? { servers: [server], warnings: [] } : { servers: [], warnings: [], error: "The JSON has neither a command nor a url." };
      } catch (error) { return { servers: [], warnings: [], error: `Invalid JSON: ${(error as Error).message}` }; }
    }
    return fromCommandLine(trimmed);
  }
  let parsed: unknown;
  try { parsed = JSON.parse(trimmed); }
  catch (error) {
    // Tolerate trailing commas and comments, which editors accept in mcp.json.
    try { parsed = JSON.parse(trimmed.replace(/^\s*\/\/.*$/gm, "").replace(/,\s*([}\]])/g, "$1")); }
    catch { return { servers: [], warnings: [], error: `Invalid JSON: ${(error as Error).message}` }; }
  }
  const warnings: string[] = [];
  if (!isRecord(parsed)) return { servers: [], warnings, error: "Expected a JSON object." };
  if (Array.isArray(parsed.inputs) && parsed.inputs.length) warnings.push("The file declares \"inputs\" (prompted values). OpenCursor does not prompt for them; ${input:...} placeholders are kept literally.");
  const map = isRecord(parsed.mcpServers) ? parsed.mcpServers : isRecord(parsed.servers) ? parsed.servers : undefined;
  const servers: ImportedServer[] = [];
  const skipped: string[] = [];
  const add = (name: string, entry: unknown) => {
    const server = isRecord(entry) ? serverFromEntry(name, entry) : undefined;
    if (server) servers.push(server); else skipped.push(name);
  };
  if (map) for (const [name, entry] of Object.entries(map)) add(name, entry);
  else if ("command" in parsed || "url" in parsed || "serverUrl" in parsed) {
    const name = typeof parsed.name === "string" && parsed.name ? parsed.name : deriveName([String(parsed.command ?? parsed.url ?? "server"), ...(Array.isArray(parsed.args) ? parsed.args.map(String) : [])]);
    add(name, parsed);
  } else {
    const entries = Object.entries(parsed).filter(([, value]) => isRecord(value) && ("command" in value || "url" in value || "serverUrl" in value));
    if (!entries.length) return { servers: [], warnings, error: "No MCP servers found. Expected \"mcpServers\", \"servers\", or a server with a command or url." };
    for (const [name, entry] of entries) add(name, entry);
  }
  if (skipped.length) warnings.push(`Skipped ${skipped.length} entr${skipped.length === 1 ? "y" : "ies"} without a command or url: ${skipped.slice(0, 5).join(", ")}.`);
  if (!servers.length) return { servers, warnings, error: "No importable servers found." };
  return { servers, warnings };
}

const REDACTED = "<redacted>";

/** Export servers in Claude Desktop (`mcpServers`) or VS Code (`servers`) shape. Secrets are redacted unless asked for. */
export function exportMcpJson(configs: readonly McpServerConfig[], format: "claude" | "vscode", includeSecrets: boolean): string {
  const entry = (config: McpServerConfig): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    const hide = (record: Record<string, string> | undefined, test: (key: string, value: string) => boolean) => record && Object.fromEntries(Object.entries(record).map(([key, value]) => [key, includeSecrets || !test(key, value) ? value : REDACTED]));
    if (format === "vscode") out.type = config.transport;
    else if (config.transport !== "stdio") out.type = config.transport === "sse" ? "sse" : "http";
    if (config.transport === "stdio") {
      out.command = config.command;
      if (config.args?.length) out.args = config.args;
      const env = hide(config.env, (key) => isSecretKey(key));
      if (env && Object.keys(env).length) out.env = env;
      if (config.cwd) out.cwd = config.cwd;
    } else {
      out.url = config.url;
      const headers = hide(config.headers, (key) => isSecretKey(key) || /^(authorization|cookie|x-api-key)$/i.test(key));
      if (headers && Object.keys(headers).length) out.headers = headers;
      if (config.oauth) out.oauth = config.oauth;
    }
    if (config.timeoutMs) out.timeoutMs = config.timeoutMs;
    if (config.enabled === false) out.disabled = true;
    return out;
  };
  const key = format === "claude" ? "mcpServers" : "servers";
  return JSON.stringify({ [key]: Object.fromEntries(configs.map((config) => [config.name, entry(config)])) }, null, 2);
}
