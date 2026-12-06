/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Custom slash commands: markdown files in `.opencursor/commands`, `.cursor/commands` and `.claude/commands` of the
// workspace (only when it is trusted) and of the user's home. A nested folder becomes a `folder:name` command.
// The file body is the prompt; `$ARGUMENTS` and `$1 $2 ...` are replaced by what the user typed after the name.

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { homedir } from "node:os";
import { isWithinDirectory } from "./scopedInstructions";

/** Largest command file that is loaded; a bigger one is skipped, not truncated (a cut-off prompt would silently change meaning). */
export const MAX_COMMAND_BYTES = 64 * 1024;
/** Most commands loaded across every folder. */
export const MAX_COMMANDS = 200;
const MAX_DEPTH = 4;
/** Command folders, in precedence order: the first one defining a name wins. */
export const COMMAND_DIRS = [".opencursor/commands", ".cursor/commands", ".claude/commands"] as const;

/** What the webview needs to list a command. */
export interface SlashCommandInfo {
  /** Without the leading slash; nested folders joined with ":". */
  name: string;
  description: string;
  argumentHint?: string;
  model?: string;
  /** Where it came from: a workspace file, a file in the user's home, or the name of an extension source (e.g. MCP prompts). */
  source: "workspace" | "user" | (string & {});
}

/** What a dynamic command's expansion yields: the prompt to send, or a message to show the user instead (no model call). */
export type SlashExpansion = { prompt: string } | { error: string };

export interface SlashCommand extends SlashCommandInfo {
  /** The prompt template. Empty for a command that has `expand`. */
  body: string;
  /**
   * Set by an extension source whose prompt is produced on demand (MCP prompts). When present it replaces the template:
   * the host must use {@link resolveSlashCommandAsync}; the synchronous {@link resolveSlashCommand} does not match such commands.
   */
  expand?: (args: string, signal?: AbortSignal) => Promise<SlashExpansion>;
}

export interface SlashCommandContext {
  workspaceRoot?: string;
  /** Workspace commands are repository-controlled text: they only load when the workspace is trusted. */
  trusted: boolean;
  /** Overrides the user's home (tests). */
  home?: string;
}

/**
 * Extension point: anything that can contribute commands (MCP prompts, plugins); a host registers one with
 * {@link registerSlashCommandSource}. File commands win over a source on a name clash.
 */
export interface SlashCommandSource {
  id: string;
  list(context: SlashCommandContext): Promise<SlashCommand[]>;
}

const sources = new Map<string, SlashCommandSource>();
export function registerSlashCommandSource(source: SlashCommandSource): () => void {
  sources.set(source.id, source);
  return () => { if (sources.get(source.id) === source) sources.delete(source.id); };
}

/** Frontmatter (`key: value` lines between `---` fences) and the remaining body. */
export function parseCommandFile(raw: string): { meta: Record<string, string>; body: string } {
  const text = raw.replace(/^﻿/, "");
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z][\w-]*)[ \t]*:[ \t]*(.*)$/.exec(line);
    if (!pair) continue;
    let value = pair[2].trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) value = value.slice(1, -1);
    meta[pair[1].toLowerCase()] = value;
  }
  return { meta, body: text.slice(match[0].length) };
}

const NAME = /^[\w.-]+(?::[\w.-]+)*$/;

/** `/name rest of the line` (the rest may span lines). Anything else (a path such as `/usr/bin`) is not a command. */
export function parseSlashInvocation(text: string): { name: string; args: string } | null {
  const match = /^\/([\w.-]+(?::[\w.-]+)*)(?:\s+([\s\S]*))?$/.exec(text.trim());
  return match ? { name: match[1], args: (match[2] ?? "").trim() } : null;
}

/** Shell-like words: whitespace separates, quotes group. */
export function splitArguments(args: string): string[] {
  const words: string[] = [];
  const pattern = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  for (let match = pattern.exec(args); match; match = pattern.exec(args)) {
    words.push(match[1] !== undefined ? match[1].replace(/\\(.)/g, "$1") : match[2] ?? match[3]);
  }
  return words;
}

/**
 * The prompt a command sends. One pass, so an argument that itself contains `$1` is never substituted again.
 * A template without any placeholder gets the arguments appended instead of dropping them.
 */
export function expandCommand(body: string, args: string): string {
  const words = splitArguments(args);
  let used = false;
  const out = body.replace(/\$ARGUMENTS|\$(\d+)/g, (_all, index?: string) => {
    used = true;
    return index === undefined ? args : words[Number(index) - 1] ?? "";
  });
  return !used && args ? `${out.trimEnd()}\n\nARGUMENTS: ${args}` : out;
}

interface Found { dir: string; real: string; source: "workspace" | "user" }

async function walk(dir: string, depth: number, found: string[], limit: number): Promise<void> {
  if (depth > MAX_DEPTH || found.length >= limit) return;
  let entries: import("node:fs").Dirent[];
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (found.length >= limit) return;
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    // Real directories only: a linked folder could point anywhere.
    if (entry.isDirectory()) await walk(full, depth + 1, found, limit);
    else if ((entry.isFile() || entry.isSymbolicLink()) && entry.name.toLowerCase().endsWith(".md")) found.push(full);
  }
}

async function readCommand(file: string, root: Found): Promise<SlashCommand | undefined> {
  try {
    // The file's real path must stay inside the command folder's real path: a link to ~/.ssh/key is refused.
    const real = await fs.realpath(file);
    if (!isWithinDirectory(root.real, real)) return undefined;
    const handle = await fs.open(real, "r");
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_COMMAND_BYTES) return undefined;
      const buffer = Buffer.alloc(info.size);
      const { bytesRead } = await handle.read(buffer, 0, info.size, 0);
      const { meta, body } = parseCommandFile(buffer.subarray(0, bytesRead).toString("utf8"));
      const relative = path.relative(root.dir, file).replace(/\.md$/i, "");
      const name = relative.split(/[\\/]/).join(":");
      if (!NAME.test(name) || !body.trim()) return undefined;
      const firstLine = body.split(/\r?\n/).find((line) => line.trim())?.replace(/^#+\s*/, "").trim() ?? "";
      return {
        name,
        description: (meta.description || firstLine).slice(0, 200),
        ...(meta["argument-hint"] ? { argumentHint: meta["argument-hint"].slice(0, 80) } : {}),
        ...(meta.model ? { model: meta.model.slice(0, 120) } : {}),
        source: root.source,
        body,
      };
    } finally { await handle.close(); }
  } catch { return undefined; }
}

async function folders(context: SlashCommandContext): Promise<Found[]> {
  const bases: { base: string; source: "workspace" | "user" }[] = [];
  if (context.workspaceRoot && context.trusted) bases.push({ base: context.workspaceRoot, source: "workspace" });
  bases.push({ base: context.home ?? homedir(), source: "user" });
  const out: Found[] = [];
  for (const { base, source } of bases) {
    for (const sub of COMMAND_DIRS) {
      const dir = path.join(base, ...sub.split("/"));
      try {
        const real = await fs.realpath(dir);
        // A command folder that is a link leading outside its base (a repo shipping .claude -> /etc) is refused.
        const realBase = await fs.realpath(base);
        if (!isWithinDirectory(realBase, real) || !(await fs.stat(real)).isDirectory()) continue;
        out.push({ dir, real, source });
      } catch { /* folder absent */ }
    }
  }
  return out;
}

/** Every available command: workspace before user, `.opencursor` before `.cursor` before `.claude`, first definition of a name wins. */
export async function loadSlashCommands(context: SlashCommandContext): Promise<SlashCommand[]> {
  const byName = new Map<string, SlashCommand>();
  for (const root of await folders(context)) {
    const files: string[] = [];
    await walk(root.dir, 0, files, MAX_COMMANDS * 2);
    for (const file of files) {
      if (byName.size >= MAX_COMMANDS) break;
      const command = await readCommand(file, root);
      if (command && !byName.has(command.name)) byName.set(command.name, command);
    }
  }
  for (const source of sources.values()) {
    try {
      for (const command of await source.list(context)) {
        if (byName.size >= MAX_COMMANDS) break;
        if (NAME.test(command.name) && !byName.has(command.name)) byName.set(command.name, { ...command, source: command.source || source.id });
      }
    } catch { /* one failing source must not hide the others */ }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function toInfo(command: SlashCommand): SlashCommandInfo {
  const { body: _body, expand: _expand, ...info } = command;
  return info;
}

/** The command a typed message invokes and the prompt it expands to, or null when it is not a known custom command. */
export function resolveSlashCommand(text: string, commands: readonly SlashCommand[]): { command: SlashCommand; prompt: string } | null {
  const invocation = parseSlashInvocation(text);
  if (!invocation) return null;
  const command = commands.find((c) => c.name === invocation.name);
  return command && !command.expand ? { command, prompt: expandCommand(command.body, invocation.args) } : null;
}

/**
 * Like {@link resolveSlashCommand} but also runs commands that expand on demand (MCP prompts). `error` is a message
 * for the user (bad arguments, server gone): show it instead of calling the model.
 */
export async function resolveSlashCommandAsync(text: string, commands: readonly SlashCommand[], signal?: AbortSignal): Promise<{ command: SlashCommand; prompt: string; error?: undefined } | { command: SlashCommand; error: string; prompt?: undefined } | null> {
  const invocation = parseSlashInvocation(text);
  if (!invocation) return null;
  const command = commands.find((c) => c.name === invocation.name);
  if (!command) return null;
  if (!command.expand) return { command, prompt: expandCommand(command.body, invocation.args) };
  try {
    const expansion = await command.expand(invocation.args, signal);
    return "error" in expansion ? { command, error: expansion.error } : { command, prompt: expansion.prompt };
  } catch (error) {
    return { command, error: error instanceof Error ? error.message : String(error) };
  }
}
