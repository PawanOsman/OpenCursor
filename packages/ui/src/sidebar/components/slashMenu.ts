/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor — AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Pure helpers of the composer's "/" command menu: what is being typed, which commands match, what a submitted line means.

export interface SlashCommandInfo {
  name: string;
  description: string;
  argumentHint?: string;
  model?: string;
  /** "builtin" for the commands the composer handles itself. */
  source: "builtin" | "workspace" | "user" | (string & {});
}

export const BUILTIN_COMMANDS: SlashCommandInfo[] = [
  { name: "compact", description: "Summarize the conversation to free context", argumentHint: "[what to keep]", source: "builtin" },
  { name: "new", description: "Start a new conversation", source: "builtin" },
  { name: "clear", description: "Clear the draft, or start a new conversation", source: "builtin" },
  { name: "model", description: "Choose the model", source: "builtin" },
  { name: "mode", description: "Switch mode", argumentHint: "<agent|ask|plan>", source: "builtin" },
  { name: "stop", description: "Stop the current run", source: "builtin" },
  { name: "init", description: "Analyze the repository and write an AGENTS.md", argumentHint: "[focus]", source: "builtin" },
  { name: "review", description: "Review your uncommitted changes", argumentHint: "[custom instructions]", source: "builtin" },
  { name: "help", description: "List the slash commands", source: "builtin" },
];

const BUILTIN_NAMES = new Set(BUILTIN_COMMANDS.map((c) => c.name));
export const isBuiltinCommand = (name: string) => BUILTIN_NAMES.has(name);

/** Slash commands are only recognised at the very start of the composer (blank space before them is ignored). */
const TYPING = /^\s*\/([\w.:-]*)$/;

/**
 * The command name being typed, given ALL text before the caret (pills and every line included), or null when the caret
 * is not in a command name: after a space the user is typing arguments, and a "/" later in a message is just text.
 */
export function slashQueryAt(textBeforeCaret: string): string | null {
  const match = TYPING.exec(textBeforeCaret);
  return match ? match[1] : null;
}

/** `/name rest` (the rest may span lines); anything else, such as a path like `/usr/bin`, is not a command. */
export function parseSlashLine(text: string): { name: string; args: string } | null {
  const match = /^\/([\w.-]+(?::[\w.-]+)*)(?:\s+([\s\S]*))?$/.exec(text.trim());
  return match ? { name: match[1], args: (match[2] ?? "").trim() } : null;
}

/** Built-ins first, then the user's commands. A custom command can never shadow a built-in. */
export function mergeCommands(custom: readonly SlashCommandInfo[]): SlashCommandInfo[] {
  return [...BUILTIN_COMMANDS, ...custom.filter((c) => !BUILTIN_NAMES.has(c.name))];
}

/** Commands whose name or description contains the query; name prefix matches first, then name matches, then description. */
export function filterCommands(commands: readonly SlashCommandInfo[], query: string, limit = 50): SlashCommandInfo[] {
  const q = query.trim().toLowerCase();
  if (!q) return commands.slice(0, limit);
  const rank = (c: SlashCommandInfo): number => {
    const name = c.name.toLowerCase();
    if (name === q) return 0;
    if (name.startsWith(q)) return 1;
    // "pr" finds "git:pr": each ":" part counts as the start of a name.
    if (name.split(":").some((part) => part.startsWith(q))) return 2;
    if (name.includes(q)) return 3;
    return c.description.toLowerCase().includes(q) ? 4 : 99;
  };
  return commands
    .map((command, index) => ({ command, index, rank: rank(command) }))
    .filter((entry) => entry.rank < 99)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.command);
}

export const INIT_PROMPT =
  "Analyze this repository and create an AGENTS.md file at the project root (update it if one already exists) that will help future coding agents work here effectively.\n\n" +
  "Explore first: the README, package/build manifests, source layout, test setup, CI configuration and any existing contributor docs or agent rules (CLAUDE.md, .cursor/rules, .github/copilot-instructions.md). Verify commands by reading the scripts that define them; do not invent any.\n\n" +
  "Include, concisely:\n" +
  "- What the project is and its high-level architecture (key directories and what lives in them)\n" +
  "- The exact commands to install, build, run, lint, type-check and test (including how to run a single test)\n" +
  "- Code style and conventions that are not obvious from the code itself\n" +
  "- Non-obvious gotchas, generated files that must not be edited by hand, and anything that has bitten contributors\n\n" +
  "Keep it focused (under about 150 lines), skip generic advice, and do not change any other files.";

export const initPrompt = (focus: string) => focus ? `${INIT_PROMPT}\n\nAdditional focus from the user: ${focus}` : INIT_PROMPT;

export const SLASH_MODES = ["agent", "ask", "plan"] as const;
export type SlashMode = (typeof SLASH_MODES)[number];
export const parseSlashMode = (arg: string): SlashMode | null => (SLASH_MODES as readonly string[]).includes(arg.trim().toLowerCase()) ? arg.trim().toLowerCase() as SlashMode : null;
