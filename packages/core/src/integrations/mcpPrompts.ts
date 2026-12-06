/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// MCP prompts as slash commands: `/mcp:<server>:<prompt> args` runs prompts/get on a connected server and sends the
// returned text as the user's message (the same way a custom command's template is sent). The text is not given any
// extra authority: it is size-capped and the structural tags the model treats as framing are neutralised.

import { splitArguments, registerSlashCommandSource, type SlashCommand, type SlashCommandContext, type SlashCommandSource, type SlashExpansion } from "../context/slashCommands";
import { escapeNotificationText } from "../agent/notificationText";
import { mcpManager, type McpPromptArgument, type McpPromptDef, type McpPromptResult, type McpServerPrompts } from "./mcpClient";

export const MCP_PROMPT_SOURCE_ID = "mcp-prompts";
/** How long a prompt list is reused when nothing signalled a change (servers that never send list_changed). */
export const MCP_PROMPT_CACHE_MS = 30_000;
const MAX_PART = 48;

/** The slice of McpManager this source needs (a fake in tests). */
export interface McpPromptsHost {
  /** Changes when the connected servers, a reconnect or a prompts/list_changed notification changes. */
  promptRevision(): string;
  listPrompts(signal?: AbortSignal): Promise<McpServerPrompts[]>;
  getPrompt(server: string, name: string, args: Record<string, string>, signal?: AbortSignal): Promise<McpPromptResult>;
}

/** A name part the slash parser accepts (`[\w.-]`), never empty, no colon. */
export function sanitizeMcpPromptName(value: string): string {
  return value.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, MAX_PART) || "x";
}

function uniqueName(base: string, taken: Set<string>): string {
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base.slice(0, MAX_PART - String(i).length - 1)}_${i}`;
  taken.add(name);
  return name;
}

const plain = (text: string | undefined, max: number): string => (text ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** `<required> [optional]`, in declared order. */
export function mcpArgumentHint(args: readonly McpPromptArgument[] | undefined): string | undefined {
  if (!args?.length) return undefined;
  return args.map((arg) => arg.required ? `<${arg.name}>` : `[${arg.name}]`).join(" ").slice(0, 80);
}

/** Positional words fill the declared arguments in order; `name=value` (a declared name) sets one explicitly. */
export function mapMcpPromptArguments(declared: readonly McpPromptArgument[], words: readonly string[]): { values: Record<string, string> } | { error: string } {
  const names = new Set(declared.map((arg) => arg.name));
  const values: Record<string, string> = {};
  const positional: string[] = [];
  for (const word of words) {
    const pair = /^([^=\s]+)=([\s\S]*)$/.exec(word);
    if (pair && names.has(pair[1])) values[pair[1]] = pair[2];
    else positional.push(word);
  }
  const free = declared.filter((arg) => !(arg.name in values));
  if (positional.length > free.length) return { error: `Too many arguments: expected at most ${declared.length}, got ${words.length}.` };
  positional.forEach((word, index) => { values[free[index].name] = word; });
  return { values };
}

function usage(command: string, declared: readonly McpPromptArgument[]): string {
  const hint = mcpArgumentHint(declared);
  return `Usage: /${command}${hint ? ` ${hint}` : ""}${declared.length ? "\nArguments may also be given as name=value." : ""}`;
}

function expander(host: McpPromptsHost, command: string, server: string, prompt: McpPromptDef): SlashCommand["expand"] {
  const declared = prompt.arguments ?? [];
  return async (args, signal): Promise<SlashExpansion> => {
    const mapped = mapMcpPromptArguments(declared, splitArguments(args));
    if ("error" in mapped) return { error: `${mapped.error}\n${usage(command, declared)}` };
    const missing = declared.filter((arg) => arg.required && !mapped.values[arg.name]?.length).map((arg) => arg.name);
    if (missing.length) return { error: `Missing required argument${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}.\n${usage(command, declared)}` };
    const result = await host.getPrompt(server, prompt.name, mapped.values, signal);
    // Tool-like content: framing tags in it must not close or open the model's structure.
    const text = escapeNotificationText(result.text).trim();
    return text ? { prompt: text } : { error: `MCP prompt ${command} returned no text.` };
  };
}

/** The commands for a set of server prompt lists. Names are sanitised and made unique per server and per prompt. */
export function buildMcpPromptCommands(host: McpPromptsHost, lists: readonly McpServerPrompts[]): SlashCommand[] {
  const out: SlashCommand[] = [];
  const servers = new Set<string>();
  for (const list of lists) {
    const serverPart = uniqueName(sanitizeMcpPromptName(list.server), servers);
    const prompts = new Set<string>();
    for (const prompt of list.prompts) {
      if (!prompt?.name) continue;
      const command = `mcp:${serverPart}:${uniqueName(sanitizeMcpPromptName(prompt.name), prompts)}`;
      const hint = mcpArgumentHint(prompt.arguments);
      out.push({
        name: command,
        description: plain(prompt.description || prompt.title, 200) || `MCP prompt from ${plain(list.server, 60)}`,
        ...(hint ? { argumentHint: hint } : {}),
        source: "mcp",
        body: "",
        expand: expander(host, command, list.server, prompt),
      });
    }
  }
  return out;
}

/** A source that lists prompts of connected servers; the list is reused until the connections or a list_changed notification change it. */
export function createMcpPromptSource(host: McpPromptsHost, now: () => number = Date.now): SlashCommandSource {
  let cache: { revision: string; at: number; lists: Promise<McpServerPrompts[]> } | undefined;
  const lists = (): Promise<McpServerPrompts[]> => {
    const revision = host.promptRevision();
    if (cache && cache.revision === revision && now() - cache.at < MCP_PROMPT_CACHE_MS) return cache.lists;
    const entry = { revision, at: now(), lists: host.listPrompts() };
    cache = entry;
    // A failed refresh must not stick around.
    entry.lists.catch(() => { if (cache === entry) cache = undefined; });
    return entry.lists;
  };
  return {
    id: MCP_PROMPT_SOURCE_ID,
    async list(context: SlashCommandContext): Promise<SlashCommand[]> {
      const all = await lists();
      // A project server is repository-controlled: it only counts in a trusted workspace (its connection is separately gated by per-definition trust).
      return buildMcpPromptCommands(host, all.filter((entry) => entry.scope !== "project" || context.trusted));
    },
  };
}

let registered: (() => void) | undefined;

/** Registers the MCP prompt source once; calling it again returns the same disposer. Disposing unregisters it. */
export function registerMcpPromptCommands(host: McpPromptsHost = mcpManager): () => void {
  if (registered) return registered;
  const unregister = registerSlashCommandSource(createMcpPromptSource(host));
  const dispose = () => { if (registered === dispose) registered = undefined; unregister(); };
  registered = dispose;
  return dispose;
}
