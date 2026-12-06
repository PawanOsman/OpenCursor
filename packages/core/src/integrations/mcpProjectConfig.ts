/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

/*
 * Project-scoped MCP servers.
 *
 * Servers authored through OpenCursor live in `<folder>/.opencursor/mcp.json` ("own" file). Servers found in
 * `<folder>/.cursor/mcp.json` and `<folder>/.mcp.json` are read-only foreign files: they execute commands from a
 * repository, so they stay disabled until the user trusts that exact definition once. Trust is stored per definition
 * hash in `<contentDir>/mcp/trusted-project-servers.json`.
 */

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import type { McpServerConfig } from "./mcpClient";
import { validateMcpServerConfig } from "./mcpValidate";

export interface ProjectMcpServer extends McpServerConfig {
  /** Absolute path of the file the definition came from. */
  sourceFile: string;
  /** Declared in a file OpenCursor does not own (.cursor/mcp.json, .mcp.json). */
  foreign: boolean;
  /** The user approved this exact definition (saved it through the dialog, or "Trust and enable"). */
  trusted: boolean;
  /** `definitionHash(root, definition)`: what a trust request must quote back, so trust is granted for the definition that was shown. */
  hash: string;
}

export const OWN_MCP_FILE = path.join(".opencursor", "mcp.json");
const FOREIGN_FILES = [path.join(".cursor", "mcp.json"), ".mcp.json"];
const MAX_FILE_BYTES = 1024 * 1024;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const stringMap = (value: unknown): Record<string, string> | undefined => {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) if (typeof entry === "string") out[key] = entry;
  return Object.keys(out).length ? out : undefined;
};

/** Parse the common `{ "mcpServers": { name: {...} } }` (or `servers`) format into configs. Invalid entries are dropped. */
export function parseMcpJson(raw: unknown): McpServerConfig[] {
  if (!isRecord(raw)) return [];
  const map = isRecord(raw.mcpServers) ? raw.mcpServers : isRecord(raw.servers) ? raw.servers : undefined;
  if (!map) return [];
  const out: McpServerConfig[] = [];
  for (const [name, value] of Object.entries(map)) {
    if (!isRecord(value)) continue;
    const type = typeof value.type === "string" ? value.type.toLowerCase() : undefined;
    const transport: McpServerConfig["transport"] = type === "sse" ? "sse" : type === "http" || type === "streamable-http" || type === "streamablehttp" ? "http" : type === "stdio" ? "stdio" : typeof value.url === "string" && !value.command ? "http" : "stdio";
    const candidate = {
      name, transport, enabled: value.disabled !== true && value.enabled !== false,
      command: value.command, args: Array.isArray(value.args) ? value.args.filter((arg): arg is string => typeof arg === "string") : undefined,
      env: stringMap(value.env), cwd: value.cwd, url: value.url, headers: stringMap(value.headers),
      oauth: isRecord(value.oauth) ? value.oauth : undefined,
      timeoutMs: typeof value.timeout === "number" ? value.timeout : typeof value.timeoutMs === "number" ? value.timeoutMs : undefined,
      description: value.description,
    };
    const checked = validateMcpServerConfig(candidate);
    if (checked.ok) out.push({ ...checked.config, scope: "project" } as McpServerConfig);
  }
  return out;
}

/** The on-disk shape of one server. */
export function serializeMcpServer(config: McpServerConfig): Record<string, unknown> {
  const entry: Record<string, unknown> = { type: config.transport };
  if (config.transport === "stdio") {
    entry.command = config.command;
    if (config.args?.length) entry.args = config.args;
    if (config.env && Object.keys(config.env).length) entry.env = config.env;
    if (config.cwd) entry.cwd = config.cwd;
  } else {
    entry.url = config.url;
    if (config.headers && Object.keys(config.headers).length) entry.headers = config.headers;
    if (config.oauth) entry.oauth = config.oauth;
  }
  if (config.timeoutMs) entry.timeoutMs = config.timeoutMs;
  if (config.description) entry.description = config.description;
  if (!config.enabled) entry.disabled = true;
  return entry;
}

export function definitionHash(root: string, config: McpServerConfig): string {
  const { name, transport, command, args, env, url, headers, cwd, oauth } = config;
  return createHash("sha256").update(JSON.stringify([path.resolve(root), name, transport, command, args, env, url, headers, cwd, oauth])).digest("hex");
}

const trustFile = (contentDir: string) => path.join(contentDir, "mcp", "trusted-project-servers.json");
async function readTrust(contentDir: string): Promise<Set<string>> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(trustFile(contentDir), "utf8"));
    return new Set(Array.isArray(parsed) ? parsed.filter((hash): hash is string => typeof hash === "string") : []);
  } catch { return new Set(); }
}

export async function trustProjectServer(root: string, contentDir: string, config: McpServerConfig): Promise<void> {
  const trusted = await readTrust(contentDir);
  trusted.add(definitionHash(root, config));
  await fs.mkdir(path.dirname(trustFile(contentDir)), { recursive: true });
  await fs.writeFile(trustFile(contentDir), JSON.stringify([...trusted].slice(-500), null, 2));
}

async function readJsonFile(file: string): Promise<unknown> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return undefined;
    return JSON.parse((await fs.readFile(file, "utf8")).replace(/^﻿/, ""));
  } catch { return undefined; }
}

/** All project servers, own file first. A name defined in the own file hides the same name in foreign files. */
export async function readProjectServers(root: string, contentDir: string): Promise<ProjectMcpServer[]> {
  const out: ProjectMcpServer[] = [];
  const names = new Set<string>();
  const trusted = await readTrust(contentDir);
  const files = [{ rel: OWN_MCP_FILE, foreign: false }, ...FOREIGN_FILES.map((rel) => ({ rel, foreign: true }))];
  for (const { rel, foreign } of files) {
    const file = path.join(root, rel);
    for (const config of parseMcpJson(await readJsonFile(file))) {
      const key = config.name.toLowerCase();
      if (names.has(key)) continue;
      names.add(key);
      // Every project definition needs a recorded trust hash: a cloned repo can ship its own .opencursor/mcp.json too.
      const hash = definitionHash(root, config);
      const isTrusted = trusted.has(hash);
      out.push({ ...config, scope: "project", sourceFile: file, foreign, trusted: isTrusted, hash, enabled: config.enabled && isTrusted });
    }
  }
  return out;
}

async function readOwn(root: string): Promise<Record<string, unknown>> {
  const parsed = await readJsonFile(path.join(root, OWN_MCP_FILE));
  return isRecord(parsed) ? parsed : {};
}

async function writeOwn(root: string, data: Record<string, unknown>): Promise<void> {
  const file = path.join(root, OWN_MCP_FILE);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(data, null, 2)}\n`);
  await fs.rename(temp, file);
}

/** Saving through the dialog is explicit consent: pass `contentDir` to record trust for the saved definition. */
export async function writeProjectServer(root: string, config: McpServerConfig, originalName?: string, contentDir?: string): Promise<void> {
  const data = await readOwn(root);
  const servers = isRecord(data.mcpServers) ? { ...data.mcpServers } : {};
  if (originalName && originalName !== config.name) delete servers[originalName];
  servers[config.name] = serializeMcpServer(config);
  await writeOwn(root, { ...data, mcpServers: servers });
  if (contentDir) {
    const [saved] = parseMcpJson({ mcpServers: { [config.name]: servers[config.name] } });
    if (saved) await trustProjectServer(root, contentDir, saved);
  }
}

export async function deleteProjectServer(root: string, name: string): Promise<boolean> {
  const data = await readOwn(root);
  if (!isRecord(data.mcpServers) || !(name in data.mcpServers)) return false;
  const servers = { ...data.mcpServers };
  delete servers[name];
  await writeOwn(root, { ...data, mcpServers: servers });
  return true;
}
